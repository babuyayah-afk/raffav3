'use strict';

const STORAGE_BUCKET = 'showcase-media';
const PRODUCT_SELECT = [
  'id', 'name', 'slug', 'description', 'status', 'scheduled_at',
  'published_at', 'created_at', 'updated_at', 'archived_at',
  'product_categories(category:categories(id,name,slug))',
  'product_collections(collection:collections(id,name,slug))',
  'variants:product_variants(id,sku,barcode,image_asset_id,is_active,attributes:product_attributes(name,value,position),prices:product_prices(price_type,amount_minor,currency))',
  'media:product_media(id,asset_id,variant_id,position,alt_text)'
].join(',');

function unwrap(operation, result) {
  if (result.error) {
    const error = new Error(`Supabase ${operation} failed: ${result.error.message}`);
    error.cause = result.error;
    error.code = result.error.code;
    throw error;
  }
  return result.data;
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, '\\$&');
}

function normalizeProduct(product) {
  const categories = (product.product_categories || [])
    .map((entry) => entry.category).filter(Boolean);
  const collections = (product.product_collections || [])
    .map((entry) => entry.collection).filter(Boolean);
  const variants = (product.variants || []).map((variant) => {
    const attributes = Object.fromEntries(
      (variant.attributes || []).map((attribute) => [attribute.name, attribute.value])
    );
    const prices = Object.fromEntries(
      (variant.prices || []).map((price) => [price.price_type, Number(price.amount_minor)])
    );
    return {
      ...variant,
      attributes,
      priceMinor: prices.base,
      compareAtMinor: prices.compare_at
    };
  });
  return { ...product, categories, collections, variants, media: product.media || [] };
}

function createProductCatalogRepository(client) {
  if (!client || typeof client.from !== 'function' || typeof client.rpc !== 'function' ||
      typeof client.storage?.from !== 'function') {
    throw new TypeError('A Supabase client with database and storage access is required.');
  }

  async function signedUrls(storagePaths) {
    if (!storagePaths.length) return new Map();
    const result = await client.storage.from(STORAGE_BUCKET).createSignedUrls(storagePaths, 3600);
    const entries = unwrap('create product media URLs', result) || [];
    if (entries.some((entry) => entry.error)) {
      throw new Error('Supabase could not sign one or more product image URLs.');
    }
    return new Map(entries.map((entry) => [entry.path, entry.signedUrl]));
  }

  async function withSignedMedia(products) {
    const normalized = products.map(normalizeProduct);
    const assetIds = [...new Set(normalized.flatMap((product) => [
      ...product.media.map((media) => media.asset_id),
      ...product.variants.map((variant) => variant.image_asset_id)
    ]).filter(Boolean))];
    if (!assetIds.length) {
      return normalized.map((product) => ({
        ...product,
        media: product.media.map((media) => ({ ...media, image_url: '' })),
        variants: product.variants.map((variant) => ({ ...variant, image_url: '' }))
      }));
    }

    const assetResult = await client.from('media_assets')
      .select('id,storage_path,alt_text')
      .in('id', assetIds)
      .is('archived_at', null);
    const assets = unwrap('read product media metadata', assetResult) || [];
    const assetById = new Map(assets.map((asset) => [asset.id, asset]));
    const urls = await signedUrls([...new Set(assets.map((asset) => asset.storage_path))]);
    return normalized.map((product) => ({
      ...product,
      media: product.media.map((media) => {
        const asset = assetById.get(media.asset_id);
        return {
          ...media,
          image_url: asset ? urls.get(asset.storage_path) || '' : '',
          image_alt: media.alt_text || asset?.alt_text || ''
        };
      }),
      variants: product.variants.map((variant) => {
        const asset = assetById.get(variant.image_asset_id);
        return {
          ...variant,
          image_url: asset ? urls.get(asset.storage_path) || '' : ''
        };
      })
    }));
  }

  async function fetchProducts(query, { publicOnly = false } = {}) {
    const start = (query.page - 1) * query.limit;
    let request = client.from('products')
      .select(PRODUCT_SELECT, { count: 'exact' });

    if (publicOnly) {
      request = request.eq('status', 'published').is('archived_at', null);
    } else if (query.status === 'archived') {
      request = request.eq('status', 'archived');
    } else {
      request = request.is('archived_at', null);
      if (query.status && query.status !== 'all') request = request.eq('status', query.status);
    }
    if (query.q) request = request.ilike('search_text', `%${escapeLike(query.q)}%`);
    for (const [table, column, id] of [
      ['product_categories', 'category_id', query.categoryId],
      ['product_collections', 'collection_id', query.collectionId]
    ]) {
      if (!id) continue;
      const relationResult = await client.from(table).select('product_id').eq(column, id);
      const productIds = (unwrap('filter products by taxonomy', relationResult) || [])
        .map((item) => item.product_id);
      if (!productIds.length) return { items: [], total: 0 };
      request = request.in('id', productIds);
    }
    request = request.order(query.sort || 'updated_at', { ascending: query.order === 'asc' })
      .range(start, start + query.limit - 1);
    const result = await request;
    const items = await withSignedMedia(unwrap('list products', result) || []);
    return { items, total: result.count || 0 };
  }

  return Object.freeze({
    async listProducts(query) {
      return fetchProducts(query);
    },

    async getProduct(id) {
      const result = await client.from('products')
        .select(PRODUCT_SELECT)
        .eq('id', id)
        .maybeSingle();
      const product = unwrap('read product', result);
      if (!product) return null;
      const [signed] = await withSignedMedia([product]);
      return signed;
    },

    async saveProduct(actorId, product, requestId) {
      const result = await client.rpc('save_admin_product', {
        p_actor_user_id: actorId,
        p_product: product,
        p_request_id: requestId || null
      });
      const id = unwrap('save product', result);
      return this.getProduct(id);
    },

    async archiveProduct(actorId, id, requestId) {
      return unwrap('archive product', await client.rpc('archive_admin_product', {
        p_actor_user_id: actorId,
        p_product_id: id,
        p_request_id: requestId || null
      }));
    },

    async listTaxonomy() {
      const [categoriesResult, collectionsResult] = await Promise.all([
        client.from('categories').select('id,name,slug,description,display_order')
          .is('archived_at', null).order('display_order').order('name'),
        client.from('collections').select('id,name,slug,description,display_order')
          .is('archived_at', null).order('display_order').order('name')
      ]);
      return {
        categories: unwrap('list product categories', categoriesResult) || [],
        collections: unwrap('list product collections', collectionsResult) || []
      };
    },

    async saveTaxonomyItem(actorId, item, requestId) {
      return unwrap('save product taxonomy item', await client.rpc(
        'save_admin_apparel_taxonomy',
        {
          p_actor_user_id: actorId,
          p_type: item.type,
          p_item: item,
          p_request_id: requestId || null
        }
      ));
    },

    async archiveTaxonomyItem(actorId, type, id, requestId) {
      return unwrap('archive product taxonomy item', await client.rpc(
        'archive_admin_apparel_taxonomy',
        {
          p_actor_user_id: actorId,
          p_type: type,
          p_item_id: id,
          p_request_id: requestId || null
        }
      ));
    },

    async publishDueProducts() {
      const count = unwrap('publish scheduled apparel products', await client.rpc(
        'publish_due_apparel_products'
      ));
      if (!Number.isSafeInteger(count) || count < 0) {
        throw new TypeError('Scheduled apparel publisher returned an invalid count.');
      }
      return count;
    },

    async listPublicProducts(query) {
      let request = client.from('products')
        .select(PRODUCT_SELECT, { count: 'exact' })
        .eq('status', 'published')
        .is('archived_at', null);
      if (query.q) request = request.ilike('search_text', `%${escapeLike(query.q)}%`);
      if (query.category) {
        const categoryResult = await client.from('categories')
          .select('id').eq('slug', query.category).is('archived_at', null).maybeSingle();
        const category = unwrap('read public product category', categoryResult);
        if (!category) return { items: [], total: 0 };
        const productIdsResult = await client.from('product_categories')
          .select('product_id').eq('category_id', category.id);
        const productIds = (unwrap('filter public products by category', productIdsResult) || [])
          .map((item) => item.product_id);
        if (!productIds.length) return { items: [], total: 0 };
        request = request.in('id', productIds);
      }
      const result = await request
        .order(query.sort || 'updated_at', { ascending: query.order === 'asc' })
        .range((query.page - 1) * query.limit, query.page * query.limit - 1);
      const items = await withSignedMedia(unwrap('list public products', result) || []);
      return { items: items.map(publicProduct), total: result.count || 0 };
    },

    async getPublicProduct(slug) {
      const result = await client.from('products')
        .select(PRODUCT_SELECT)
        .eq('slug', slug)
        .eq('status', 'published')
        .is('archived_at', null)
        .maybeSingle();
      const product = unwrap('read public product', result);
      if (!product) return null;
      const [signed] = await withSignedMedia([product]);
      return publicProduct(signed);
    }
  });
}

function publicProduct(product) {
  const variants = product.variants.filter((variant) => variant.is_active).map((variant) => ({
    id: variant.id,
    sku: variant.sku,
    barcode: variant.barcode,
    attributes: variant.attributes,
    priceMinor: variant.priceMinor ?? null,
    currency: 'KES',
    image: variant.image_url || ''
  }));
  const prices = variants.map((variant) => variant.priceMinor).filter(Number.isSafeInteger);
  return {
    id: product.id,
    name: product.name,
    slug: product.slug,
    description: product.description,
    status: 'published',
    categories: product.categories,
    collections: product.collections,
    variants,
    minPriceMinor: prices.length ? Math.min(...prices) : null,
    maxPriceMinor: prices.length ? Math.max(...prices) : null,
    currency: 'KES',
    images: product.media.map((media) => ({
      url: media.image_url,
      alt: media.image_alt,
      position: media.position
    }))
  };
}

module.exports = { createProductCatalogRepository, publicProduct };
