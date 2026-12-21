export const maxDuration = 300;

const axios = require('axios');
const crypto = require('crypto');
require('dotenv').config();

// ---- Configuration ----
const FRAMER_PROJECT_URL = process.env.FRAMER_PROJECT_URL;
const FRAMER_API_KEY = process.env.FRAMER_API_KEY;
const FRAMER_COLLECTION_ID = process.env.FRAMER_COLLECTION_ID;
const EVERREAL_TOKEN_URL = process.env.EVERREAL_TOKEN_URL;
const EVERREAL_CLIENT_ID = process.env.EVERREAL_CLIENT_ID;
const EVERREAL_CLIENT_SECRET = process.env.EVERREAL_CLIENT_SECRET;
const EVERREAL_LISTINGS_URL = process.env.EVERREAL_LISTINGS_URL;

// Public exposé base (used to determine price visibility)
const EVERREAL_PUBLIC_EXPOSE_BASE = 'https://wekagmbh.everreal.co/api/prism/public/expose';

// ---- 1. Get EverReal Access Token ----
async function getEverRealToken() {
  try {
    const response = await axios.post(EVERREAL_TOKEN_URL, {
      username: process.env.EVERREAL_USERNAME,
      password: process.env.EVERREAL_PASSWORD,
      client_id: process.env.EVERREAL_CLIENT_ID,
      client_secret: process.env.EVERREAL_CLIENT_SECRET,
      grant_type: 'password',
    });
    return response.data.access_token;
  } catch (error) {
    console.error('Error fetching token:', error.response?.data || error.message);
    throw error;
  }
}

// ---- 2. Fetch Active Listings from EverReal ----
async function getActiveListings(token) {
  try {
    const query = `
      query ListingsQuery($isActive: Boolean, $isArchived: Boolean) {
        listings(
          input: {
            paging: { take: 1000, skip: 0 }
            filter: {
              isActive: $isActive
              isArchived: $isArchived
            }
          }
        ) {
          id
          title
          type
          status
          isActive
          availableFrom
          contractDetails {
            currency
            rent
            totalMonthlyRent
            displayAmount
          }
          property {
            fullAddress
          }
          unit {
            livingSurface
            rooms {
              rooms
            }
          }
          coverPicture {
            resourcePath
          }
          pictures {
            resourcePath
          }
          descriptions {
            object
            amenities
            location
            other
          }
        }
      }
    `;

    const response = await axios.post(
      EVERREAL_LISTINGS_URL,
      { query, variables: { isActive: true, isArchived: false } },
      {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      }
    );

    return response.data?.data?.listings || [];
  } catch (error) {
    console.error('Error fetching listings:', error.response?.data || error.message);
    throw error;
  }
}

// ---- 3. Framer SDK Operations ----
let framerConnection;
let fieldSchema = null;

async function getFramerConnection() {
  if (!framerConnection) {
    console.log('🔌 Connecting to Framer project...');
    const framerModule = await import('framer-api');
    const connect = framerModule.connect;
    framerConnection = await connect(FRAMER_PROJECT_URL, FRAMER_API_KEY);
    console.log('✅ Connected to Framer project');
  }
  return framerConnection;
}

async function getCollectionSchema(collectionId) {
  if (fieldSchema) return fieldSchema;
  const framer = await getFramerConnection();
  const collection = await framer.getCollection(collectionId);
  if (!collection) throw new Error(`Collection ${collectionId} not found`);
  const fields = await collection.getFields();
  const schema = {};
  fields.forEach((field) => {
    schema[field.name] = { id: field.id, type: field.type };
  });
  fieldSchema = schema;
  console.log('📋 Field schema:', schema);
  return schema;
}

async function getFramerItems(collectionId) {
  const framer = await getFramerConnection();
  const collection = await framer.getCollection(collectionId);
  if (!collection) throw new Error(`Collection ${collectionId} not found`);
  const items = await collection.getItems();
  console.log(`📁 Found ${items.length} existing items in Framer collection`);
  return items;
}

async function createFramerItem(collectionId, slug, fieldData) {
  const framer = await getFramerConnection();
  const collection = await framer.getCollection(collectionId);
  if (!collection) throw new Error(`Collection ${collectionId} not found`);
  const newItem = await collection.addItems([{ slug, fieldData }]);
  return newItem[0];
}

async function updateFramerItem(collectionId, itemId, slug, fieldData) {
  const framer = await getFramerConnection();
  const collection = await framer.getCollection(collectionId);
  if (!collection) throw new Error(`Collection ${collectionId} not found`);
  const payload = { id: itemId, fieldData };
  if (slug) payload.slug = slug;
  await collection.addItems([payload]);
}

function buildFieldEntry(fieldInfo, value) {
  const type = fieldInfo.type;
  if (type === 'string') {
    return { type: 'string', value: value !== undefined && value !== null ? String(value) : '' };
  }
  if (type === 'number') {
    const num = typeof value === 'number' ? value : Number(value);
    return { type: 'number', value: isNaN(num) ? 0 : num };
  }
  if (type === 'boolean') {
    return { type: 'boolean', value: value ?? true };
  }
  if (type === 'date') {
    return { type: 'date', value: value || null };
  }
  if (type === 'image' || type === 'file') {
    return { type: type, value: null };
  }
  return null;
}

// =====================================================================
// Slug helpers (unchanged)
// =====================================================================

function isUuid(slug) {
  return !!slug && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(slug);
}

function isReadableSlug(slug) {
  return !!slug && !isUuid(slug) && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug);
}

function normalizeGerman(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-');
}

function typeToNoun(type) {
  const map = {
    RENT_APARTMENT: 'wohnung',
    SELL_APARTMENT: 'wohnung',
    RENT_HOUSE: 'haus',
    SELL_HOUSE: 'haus',
    RENT_OFFICE: 'buero',
    RENT_STORE: 'ladenflaeche',
    RENT_PARKING: 'stellplatz',
    SELL_RESIDENTIAL_LAND: 'grundstueck',
  };
  return map[type] || 'immobilie';
}

function parseAddress(fullAddress) {
  const full = String(fullAddress || '').trim();
  const comma = full.indexOf(',');
  let street = '';
  let city = '';
  if (comma > -1) {
    street = full.slice(0, comma).trim();
    const tail = full.slice(comma + 1).trim();
    const m = tail.match(/^\d{5}\s+(.+)$/);
    city = (m ? m[1] : tail).replace(/^Gemeinde\s+/i, '').trim();
  } else {
    const m = full.match(/(\d{5})\s+(.+)$/);
    if (m) {
      city = m[2].replace(/^Gemeinde\s+/i, '').trim();
      street = full.slice(0, full.indexOf(m[0])).replace(/,\s*$/, '').trim();
    } else {
      street = full;
    }
  }
  return { street, city };
}

function buildBaseSlug(listing) {
  const { street, city } = parseAddress(listing.property?.fullAddress);
  let useStreet = street;
  if (!useStreet) {
    const parts = String(listing.title || '').split('|');
    useStreet = parts[parts.length - 1].trim();
  }
  const parts = [typeToNoun(listing.type), normalizeGerman(city), normalizeGerman(useStreet)].filter(Boolean);
  if (parts.length === 0) {
    return `listing-${String(listing.id).slice(0, 8)}`;
  }
  return parts.join('-');
}

function uniqueSlug(baseSlug, listing, reserved) {
  if (!reserved.has(baseSlug)) return baseSlug;
  const rooms = listing.unit?.rooms?.rooms;
  if (rooms) {
    const c = `${baseSlug}-${rooms}-zimmer`;
    if (!reserved.has(c)) return c;
  }
  const area = listing.unit?.livingSurface;
  if (area) {
    const c = `${baseSlug}-${Math.round(area)}-qm`;
    if (!reserved.has(c)) return c;
  }
  const uuid = String(listing.id).replace(/-/g, '');
  for (let len = 8; len <= uuid.length; len += 2) {
    const c = `${baseSlug}-${uuid.slice(0, len)}`;
    if (!reserved.has(c)) return c;
  }
  return `${baseSlug}-${uuid}`;
}

// =====================================================================
// priceOnRequest helpers (unchanged)
// =====================================================================

async function getPriceUponRequest(listingId) {
  const url = `${EVERREAL_PUBLIC_EXPOSE_BASE}/${listingId}`;
  try {
    const r = await axios.get(url, {
      timeout: 10000,
      headers: {
        'User-Agent': 'everreal-framer-sync/1.0 (price-visibility-check)',
        'Accept': 'application/json',
      },
      validateStatus: () => true,
    });
    if (r.status !== 200) {
      console.warn(`⚠️ priceUponRequest fetch for ${listingId} returned HTTP ${r.status}`);
      return null;
    }
    const cd = r.data?.contractDetails;
    if (!cd) return null;
    if (cd.priceUponRequest === true) return true;
    if (cd.priceUponRequest === false || cd.priceUponRequest === null) return false;
    return null;
  } catch (err) {
    console.warn(`⚠️ priceUponRequest fetch failed for ${listingId}: ${err.message}`);
    return null;
  }
}

async function mapWithConcurrency(items, fn, concurrency = 5) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (true) {
      const i = cursor++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  }
  const n = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: n }, () => worker()));
  return results;
}

// =====================================================================
// Sync (UNCHANGED)
// =====================================================================

async function sync() {
  console.log('🔄 Starting sync...');

  if (!FRAMER_PROJECT_URL || !FRAMER_PROJECT_URL.startsWith('https://')) {
    throw new Error('FRAMER_PROJECT_URL is missing or invalid.');
  }

  const stats = {
    listingsFetched: 0,
    existingItems: 0,
    created: 0,
    updated: 0,
    inactivated: 0,
    virtualTourLinksSet: 0,
    slugsMigrated: 0,
    slugsPreserved: 0,
    priceOnRequestTrue: 0,
    priceOnRequestFalse: 0,
    skipped: 0,
  };

  try {
    const token = await getEverRealToken();
    console.log('✅ Token obtained from EverReal.');

    const listings = await getActiveListings(token);
    stats.listingsFetched = listings.length;
    console.log(`📋 Fetched ${stats.listingsFetched} active listings from EverReal.`);

    const schema = await getCollectionSchema(FRAMER_COLLECTION_ID);

    if (!schema.priceOnRequest) {
      throw new Error(
        'CMS field "priceOnRequest" (boolean) is missing from the Framer Listings collection. ' +
        'Add it manually in Framer before running the sync.'
      );
    }

    const existingItems = await getFramerItems(FRAMER_COLLECTION_ID);
    stats.existingItems = existingItems.length;

    const idFieldId = schema.id.id;
    const framerMap = new Map();
    const reservedSlugs = new Set();

    existingItems.forEach((item) => {
      if (item.fieldData && item.fieldData[idFieldId]) {
        const listingId = item.fieldData[idFieldId].value;
        if (listingId) framerMap.set(listingId, item);
      }
      if (isReadableSlug(item.slug)) {
        reservedSlugs.add(item.slug);
      }
    });

    console.log(`📊 Found ${framerMap.size} existing items with matching IDs`);

    console.log(`🔎 Fetching price visibility flags for ${listings.length} listings (concurrency 5)...`);
    const priceFetchStart = Date.now();
    const priceFlags = await mapWithConcurrency(
      listings,
      (l) => getPriceUponRequest(String(l.id)),
      5
    );
    const priceFetchMs = Date.now() - priceFetchStart;

    const hiddenCount = priceFlags.filter((f) => f === true).length;
    const unknownCount = priceFlags.filter((f) => f === null).length;
    const shownCount = listings.length - hiddenCount - unknownCount;
    console.log(
      `   → ${hiddenCount} hidden, ${shownCount} shown, ${unknownCount} unknown (took ${priceFetchMs}ms)`
    );

    for (let i = 0; i < listings.length; i++) {
      const listing = listings[i];
      const listingId = String(listing.id);

      const priceHidden = priceFlags[i];
      if (priceHidden === null) {
        console.warn(`⚠️ Skipping ${listingId} — could not determine price visibility`);
        stats.skipped++;
        continue;
      }

      const fieldData = {};

      const addField = (fieldName, value) => {
        const fieldInfo = schema[fieldName];
        if (!fieldInfo) {
          console.warn(`⚠️ Field "${fieldName}" not found in schema, skipping.`);
          return;
        }
        const entry = buildFieldEntry(fieldInfo, value);
        if (entry) fieldData[fieldInfo.id] = entry;
      };

      addField('id', listingId);
      addField('title', listing.title);
      addField('type', listing.type);
      addField('status', listing.status);
      addField('isActive', listing.isActive);
      addField('availableFrom', listing.availableFrom);
      addField('contractDetails_currency', listing.contractDetails?.currency);
      addField('contractDetails_rent', listing.contractDetails?.rent);
      addField('contractDetails_totalMonthlyRent', listing.contractDetails?.totalMonthlyRent);
      addField('contractDetails_displayAmount', listing.contractDetails?.displayAmount);
      addField('property_fullAddress', listing.property?.fullAddress);
      addField('unit_livingSurface', listing.unit?.livingSurface);
      addField('unit_rooms_rooms', listing.unit?.rooms?.rooms);
      addField('coverPicture_resourcePath', listing.coverPicture?.resourcePath);
      addField('pictures_resourcePath', listing.pictures?.map(p => p.resourcePath).join(', ') || '');
      addField('descriptions_object', listing.descriptions?.object);
      addField('descriptions_amenities', listing.descriptions?.amenities);
      addField('descriptions_location', listing.descriptions?.location);
      addField('descriptions_other', listing.descriptions?.other);

      const exposeUrl = `https://wekagmbh.everreal.co/candidates/public/expose/${listingId}`;
      addField('virtualTourLink', exposeUrl);
      console.log(`🔗 Generated virtualTourLink for ${listingId}: ${exposeUrl}`);
      stats.virtualTourLinksSet++;

      addField('priceOnRequest', priceHidden);
      if (priceHidden) {
        stats.priceOnRequestTrue++;
        console.log(`💰 ${listingId} — price hidden (writes priceOnRequest: true)`);
      } else {
        stats.priceOnRequestFalse++;
      }

      const existingItem = framerMap.get(listingId);
      let slugToWrite = null;

      if (existingItem && isReadableSlug(existingItem.slug)) {
        slugToWrite = existingItem.slug;
        stats.slugsPreserved++;
      } else {
        const base = buildBaseSlug(listing);
        const candidate = uniqueSlug(base, listing, reservedSlugs);
        reservedSlugs.add(candidate);
        slugToWrite = candidate;
        stats.slugsMigrated++;
        if (existingItem) {
          console.log(`🔧 Slug migration for ${listingId}: "${existingItem.slug || '(empty)'}" → "${candidate}"`);
        }
      }

      try {
        if (existingItem) {
          await updateFramerItem(FRAMER_COLLECTION_ID, existingItem.id, slugToWrite, fieldData);
          stats.updated++;
          console.log(`🔄 Updated listing ${listingId} (slug: ${slugToWrite})`);
        } else {
          await createFramerItem(FRAMER_COLLECTION_ID, slugToWrite, fieldData);
          stats.created++;
          console.log(`➕ Created listing ${listingId} (slug: ${slugToWrite})`);
        }
      } catch (err) {
        console.error(`❌ Failed to process listing ${listingId}:`, err.message);
        console.error('📄 Field data sent:', JSON.stringify(fieldData, null, 2));
        if (err.stack) console.error('📄 Stack:', err.stack);
      }
    }

    const fetchedIds = new Set(listings.map(l => l.id));
    for (const [listingId, item] of framerMap) {
      if (!fetchedIds.has(listingId)) {
        const fieldData = {};
        if (schema.isActive) {
          fieldData[schema.isActive.id] = { type: 'boolean', value: false };
        }
        if (schema.status) {
          fieldData[schema.status.id] = { type: 'string', value: 'INACTIVE' };
        }
        try {
          await updateFramerItem(FRAMER_COLLECTION_ID, item.id, null, fieldData);
          stats.inactivated++;
          console.log(`🔕 Inactivated listing ${listingId}`);
        } catch (err) {
          console.error(`❌ Failed to inactivate listing ${listingId}:`, err.message);
        }
      }
    }

    console.log('✅ Sync completed!');
    console.log(
      `📊 Summary: ${stats.created} created, ${stats.updated} updated, ${stats.inactivated} inactivated, ` +
      `${stats.virtualTourLinksSet} virtualTourLinks set, ${stats.slugsMigrated} slugs migrated, ` +
      `${stats.slugsPreserved} slugs preserved.`
    );
    console.log(
      `💰 priceOnRequest: ${stats.priceOnRequestTrue} hidden, ${stats.priceOnRequestFalse} shown, ` +
      `${stats.skipped} skipped (unknown).`
    );
    if (stats.skipped > 0) {
      console.warn(
        `⚠️ ${stats.skipped} listing(s) were skipped because price visibility could not be determined. ` +
        `They retain their previous CMS state. Check logs above for which IDs.`
      );
    }

    return stats;
  } catch (error) {
    console.error('❌ Sync failed:', error.message);
    if (error.stack) console.error('📄 Stack trace:', error.stack);
    throw error;
  }
}

// ---- Framer Publish/Deploy (unchanged) ----
async function publishFramerProject() {
  const framer = await getFramerConnection();
  console.log('📤 Publishing Framer project...');
  const result = await framer.publish();
  const deploymentId = result.deployment.id;
  console.log(`✅ Published. Deployment ID: ${deploymentId}`);
  return deploymentId;
}

async function deployFramerProject(deploymentId) {
  const framer = await getFramerConnection();
  console.log(`🚀 Deploying deployment ${deploymentId}...`);
  await framer.deploy(deploymentId);
  console.log(`✅ Deployment ${deploymentId} is live.`);
}

async function disconnectFramer() {
  if (framerConnection && typeof framerConnection.disconnect === 'function') {
    await framerConnection.disconnect();
    console.log('🔌 Disconnected from Framer.');
    framerConnection = null;
  }
}

// =====================================================================
// NEW: Execution metadata + report rendering
// =====================================================================

function generateExecutionId() {
  try {
    return crypto.randomUUID();
  } catch (e) {
    return `exec-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return `${m}m ${s}s`;
}

function formatDate(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function renderReport({ success, stats, execution, error }) {
  const s = stats || {
    listingsFetched: 0, existingItems: 0, created: 0, updated: 0,
    inactivated: 0, virtualTourLinksSet: 0, slugsMigrated: 0,
    slugsPreserved: 0, priceOnRequestTrue: 0, priceOnRequestFalse: 0, skipped: 0,
  };

  const isError = !success;
  const statusClass = isError ? 'error' : 'success';
  const statusLabel = isError ? 'FAILED' : 'SUCCESSFUL';
  const statusMessage = isError
    ? 'Property synchronization encountered an error.'
    : 'Property synchronization completed successfully.';

  const dateStr = formatDate(execution.timestamp);
  const durationStr = formatDuration(execution.durationMs);
  const errorBlock = isError && error
    ? `<div class="error-detail"><span class="error-detail-label">Error</span><span class="error-detail-value">${escapeHtml(error)}</span></div>`
    : '';

  const tile = (label, value, accent = '') =>
    `<div class="metric-tile${accent ? ` accent-${accent}` : ''}"><div class="metric-label">${escapeHtml(label)}</div><div class="metric-value">${escapeHtml(String(value))}</div></div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>EverReal → Framer | Synchronization Report</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { height: 100%; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
    background: #eef2f6;
    color: #0f172a;
    line-height: 1.5;
    padding: 24px 16px;
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
  }
  .container {
    max-width: 1080px;
    margin: 0 auto;
    background: #ffffff;
    border-radius: 14px;
    box-shadow: 0 10px 40px rgba(15, 23, 42, 0.08), 0 2px 8px rgba(15, 23, 42, 0.04);
    overflow: hidden;
    border: 1px solid #e2e8f0;
  }
  /* Header */
  .header {
    background: #0f172a;
    color: #ffffff;
    padding: 32px 40px;
  }
  .header-top {
    display: flex;
    align-items: center;
    gap: 16px;
    margin-bottom: 14px;
  }
  .brand-mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 48px;
    height: 48px;
    border-radius: 10px;
    background: rgba(96, 165, 250, 0.15);
    border: 1px solid rgba(96, 165, 250, 0.35);
    color: #93c5fd;
    font-weight: 800;
    font-size: 14px;
    letter-spacing: 0.02em;
  }
  .header h1 {
    font-size: 20px;
    font-weight: 700;
    letter-spacing: -0.01em;
    margin-bottom: 2px;
  }
  .subtitle {
    font-size: 13px;
    color: #94a3b8;
    font-weight: 500;
  }
  .tagline {
    font-size: 13px;
    color: #cbd5e1;
    padding-top: 14px;
    border-top: 1px solid rgba(148, 163, 184, 0.15);
  }
  /* Status */
  .status-banner {
    padding: 28px 40px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 24px;
    background: #ffffff;
    border-bottom: 1px solid #e2e8f0;
    flex-wrap: wrap;
  }
  .status-left {
    display: flex;
    align-items: center;
    gap: 18px;
  }
  .status-badge {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 8px 16px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    white-space: nowrap;
  }
  .status-badge.success { background: #dcfce7; color: #166534; border: 1px solid #bbf7d0; }
  .status-badge.error { background: #fee2e2; color: #991b1b; border: 1px solid #fecaca; }
  .status-badge .dot {
    width: 8px; height: 8px; border-radius: 50%;
    background: currentColor; opacity: 0.9;
  }
  .status-message {
    font-size: 15px;
    color: #334155;
    font-weight: 500;
  }
  .direction-chip {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 6px 14px;
    background: #f1f5f9;
    border: 1px solid #e2e8f0;
    border-radius: 6px;
    font-size: 13px;
    font-weight: 600;
    color: #334155;
    white-space: nowrap;
  }
  /* Meta */
  .meta-bar {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 1px;
    background: #e2e8f0;
    border-bottom: 1px solid #e2e8f0;
  }
  .meta-item {
    background: #f8fafc;
    padding: 16px 40px;
  }
  .meta-label {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: #64748b;
    margin-bottom: 4px;
    font-weight: 600;
  }
  .meta-value {
    font-size: 14px;
    font-weight: 600;
    color: #0f172a;
  }
  .meta-value.mono {
    font-family: ui-monospace, SFMono-Regular, 'SF Mono', Monaco, Consolas, monospace;
    font-size: 12.5px;
    word-break: break-all;
  }
  /* Metrics */
  .metrics { padding: 32px 40px; }
  .section { margin-bottom: 32px; }
  .section:last-child { margin-bottom: 0; }
  .section-header {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #475569;
    margin-bottom: 14px;
    padding-bottom: 8px;
    border-bottom: 1px solid #e2e8f0;
  }
  .section-header::before {
    content: '';
    display: block;
    width: 3px;
    height: 14px;
    background: #3b82f6;
    border-radius: 2px;
  }
  .metric-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
    gap: 12px;
  }
  .metric-tile {
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    padding: 14px 16px;
  }
  .metric-label {
    font-size: 12px;
    color: #64748b;
    margin-bottom: 6px;
    font-weight: 500;
  }
  .metric-value {
    font-size: 24px;
    font-weight: 700;
    color: #0f172a;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.01em;
  }
  .metric-tile.accent-green .metric-value { color: #059669; }
  .metric-tile.accent-blue .metric-value { color: #2563eb; }
  .metric-tile.accent-amber .metric-value { color: #d97706; }
  .metric-tile.accent-slate .metric-value { color: #475569; }
  /* Error block */
  .error-detail {
    margin: 0 40px 24px;
    padding: 14px 18px;
    background: #fef2f2;
    border: 1px solid #fecaca;
    border-radius: 8px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .error-detail-label {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: #991b1b;
    font-weight: 700;
  }
  .error-detail-value {
    font-size: 13px;
    color: #7f1d1d;
    font-family: ui-monospace, SFMono-Regular, 'SF Mono', Monaco, Consolas, monospace;
    word-break: break-word;
  }
  /* Footer */
  .footer {
    padding: 24px 40px;
    background: #f8fafc;
    border-top: 1px solid #e2e8f0;
    text-align: center;
  }
  .footer-title {
    font-size: 13px;
    font-weight: 700;
    color: #0f172a;
    margin-bottom: 2px;
  }
  .footer-sub {
    font-size: 12px;
    color: #64748b;
    margin-bottom: 8px;
  }
  .footer-credit {
    font-size: 12px;
    color: #475569;
    font-weight: 600;
  }
  /* Responsive */
  @media (max-width: 720px) {
    body { padding: 12px 8px; }
    .header, .status-banner, .metrics, .footer { padding-left: 20px; padding-right: 20px; }
    .meta-bar { grid-template-columns: 1fr; }
    .meta-item { padding: 12px 20px; }
    .metric-grid { grid-template-columns: repeat(2, 1fr); }
    .status-banner { flex-direction: column; align-items: flex-start; }
    .header-top { flex-wrap: wrap; }
    .error-detail { margin-left: 20px; margin-right: 20px; }
  }
  @media (max-width: 420px) {
    .metric-grid { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
<div class="container">
  <header class="header">
    <div class="header-top">
      <div class="brand-mark">E→F</div>
      <div>
        <h1>EverReal → Framer</h1>
        <p class="subtitle">Custom Property Synchronization System</p>
      </div>
    </div>
    <p class="tagline">Automated Property Data Synchronization</p>
  </header>

  <section class="status-banner">
    <div class="status-left">
      <span class="status-badge ${statusClass}"><span class="dot"></span>${statusLabel}</span>
      <span class="status-message">${escapeHtml(statusMessage)}</span>
    </div>
    <span class="direction-chip">EverReal → Framer CMS</span>
  </section>

  <section class="meta-bar">
    <div class="meta-item">
      <div class="meta-label">Executed</div>
      <div class="meta-value">${escapeHtml(dateStr)}</div>
    </div>
    <div class="meta-item">
      <div class="meta-label">Execution ID</div>
      <div class="meta-value mono">${escapeHtml(execution.id)}</div>
    </div>
    <div class="meta-item">
      <div class="meta-label">Duration</div>
      <div class="meta-value">${escapeHtml(durationStr)}</div>
    </div>
  </section>

  ${errorBlock}

  <section class="metrics">
    <div class="section">
      <div class="section-header">Property Synchronization</div>
      <div class="metric-grid">
        ${tile('Listings fetched', s.listingsFetched)}
        ${tile('Existing items', s.existingItems)}
        ${tile('Created', s.created, 'green')}
        ${tile('Updated', s.updated, 'blue')}
        ${tile('Inactivated', s.inactivated, 'amber')}
        ${tile('Skipped', s.skipped, s.skipped > 0 ? 'amber' : 'slate')}
      </div>
    </div>

    <div class="section">
      <div class="section-header">Data Enrichment</div>
      <div class="metric-grid">
        ${tile('Virtual tour links set', s.virtualTourLinksSet)}
        ${tile('Slugs migrated', s.slugsMigrated)}
        ${tile('Slugs preserved', s.slugsPreserved)}
      </div>
    </div>

    <div class="section">
      <div class="section-header">Pricing Configuration</div>
      <div class="metric-grid">
        ${tile('Price on request enabled', s.priceOnRequestTrue)}
        ${tile('Standard pricing', s.priceOnRequestFalse)}
      </div>
    </div>
  </section>

  <footer class="footer">
    <div class="footer-title">Custom EverReal–Framer Integration</div>
    <div class="footer-sub">Property data synchronization and CMS automation.</div>
    <div class="footer-credit">Developed and maintained by Papson Builds.</div>
  </footer>
</div>
</body>
</html>`;
}

// =====================================================================
// Vercel Handler (extended, JSON path preserved)
// =====================================================================

module.exports = async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  // Report mode is opt-in. Default behavior (cron) is unchanged.
  const wantsHtml =
    req.query && (req.query.report === 'html' || req.query.report === '1' || req.query.report === 'true');

  const executionStart = Date.now();
  const executionId = generateExecutionId();
  const executionTimestamp = new Date().toISOString();

  // Used only for the HTML report; never added to the JSON response.
  const execution = { id: executionId, timestamp: executionTimestamp, durationMs: 0 };

  try {
    console.log('🔄 Vercel cron: Starting sync...');
    const stats = await sync();
    console.log('✅ Vercel cron: Sync completed successfully.');

    if (stats.created > 0 || stats.updated > 0 || stats.inactivated > 0) {
      console.log(`📊 Changes detected: ${stats.created} created, ${stats.updated} updated, ${stats.inactivated} inactivated.`);
      const deploymentId = await publishFramerProject();
      await deployFramerProject(deploymentId);
    } else {
      console.log('ℹ️ No changes detected; skipping publish.');
    }

    execution.durationMs = Date.now() - executionStart;

    if (wantsHtml) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(200).send(renderReport({ success: true, stats, execution }));
    } else {
      // EXACT original JSON shape — do not modify.
      res.status(200).json({
        message: 'Sync completed successfully',
        stats: stats,
      });
    }
  } catch (error) {
    console.error('❌ Vercel cron: Sync failed:', error.message);
    execution.durationMs = Date.now() - executionStart;

    if (wantsHtml) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(500).send(
        renderReport({ success: false, stats: null, execution, error: error.message })
      );
    } else {
      // EXACT original JSON shape — do not modify.
      res.status(500).json({ error: error.message });
    }
  } finally {
    await disconnectFramer();
  }
};
