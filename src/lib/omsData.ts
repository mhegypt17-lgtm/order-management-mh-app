import { unstable_noStore as noStore, unstable_cache } from 'next/cache'
import { supabase } from '@/lib/supabase'
import { cairoDateString } from '@/lib/cairoTime'
import {
  CatalogueEntry,
  ONLINE_CATALOGUE_KEY,
  catalogueBasePrice,
  catalogueOfferPrice,
  resolveCatalogueKey,
} from '@/lib/catalogue'
import {
  CustomerIntelligenceConfig,
  DEFAULT_CUSTOMER_INTELLIGENCE_CONFIG,
} from '@/lib/customerIntelligence'

export interface CustomerRecord {
  id: string
  phone: string
  customerName: string
  email?: string
  notes?: string
  wallet?: number
  createdAt: string
  updatedAt: string
  status?: 'active' | 'warning' | 'suspended'
  statusReason?: string | null
  statusUpdatedAt?: string | null
  statusUpdatedBy?: string | null
  // Retention controls (per-customer opt-out / snooze for auto follow-ups)
  doNotFollowUp?: boolean
  followUpSnoozeUntil?: string | null
  // Manual B2B flag, set at creation or via the edit modal. The displayed
  // badge is this OR'd with "any order placed with orderType === 'B2B'" —
  // see GET /api/crm/customers and GET /api/crm/customers/[id].
  isB2B?: boolean
}

export interface CustomerAddressRecord {
  id: string
  customerId: string
  addressLabel: string
  area?: string
  subArea?: string
  streetAddress: string
  googleMapsLink: string
  createdAt: string
}

export interface OrderRecord {
  id: string
  appOrderNo: string
  orderDate: string
  orderTime: string
  orderType: 'B2B' | 'Online' | 'Instashop' | 'App'
  orderReceiver: string
  orderMethod: string
  customerType: 'جديد' | 'قديم' | 'عائد' | 'استكمال' | 'استرجاع' | 'استبدال' | 'تسويق' | 'تعويض' | 'فحص' | 'تحصيل'
  customerSource: string
  orderStatus: 'تم' | 'مؤجل' | 'لاغي' | 'حجز'
  cancellationReason: 'نفاد المنتج' | 'عدم توفر' | 'تأخير التوصيل' | 'سعر مرتفع' | 'موعد غير مناسب' | 'Other' | null
  paymentMethod: 'Instapay' | 'Cash' | 'Visa' | 'Credit'
  customerId: string
  deliveryAddressId: string
  notes: string
  followUp: boolean
  followUpNotes: string
  subtotal: number
  deliveryFee: number
  orderTotal: number
  createdBy: string
  createdAt: string
  updatedAt: string
  isScheduled?: boolean
  scheduledDate?: string | null
  scheduledTimeSlot?: string | null
  scheduledSpecificTime?: string | null
  isPriority?: boolean
  priorityReason?: string | null
  /**
   * Voucher / discount-code applied at save time. `discountCode` is the
   * uppercase code, `discountAmount` is the validated EGP discount (≥ 0),
   * and `netTotal` is `orderTotal - discountAmount` — the amount the
   * branch collects from the customer.
   */
  discountCode?: string | null
  discountAmount?: number | null
  netTotal?: number | null
  /**
   * Amount of the customer's wallet credit consumed by this order. Applied
   * as an extra discount on top of any voucher code: `netTotal =
   * max(0, orderTotal - discountAmount - walletUsed)`. The API mirrors
   * this delta back onto the customer's running wallet balance on every
   * create/edit so the two sides stay in sync.
   */
  walletUsed?: number | null
  /**
   * B2B negotiated/manual discount — a CS/sales-entered override (percent
   * or fixed EGP amount) applied on top of orderTotal, independent of any
   * promo/voucher discountCode. `manualDiscountAmount` is the resolved EGP
   * value (already capped to orderTotal) actually subtracted into netTotal:
   * `netTotal = max(0, orderTotal - discountAmount - manualDiscountAmount - walletUsed)`.
   * `manualDiscountReason` is a required-in-UI free-text audit note (e.g.
   * "اتفاق تفاوضي مع العميل").
   */
  manualDiscountType?: 'percent' | 'fixed' | null
  manualDiscountValue?: number | null
  manualDiscountAmount?: number | null
  manualDiscountReason?: string | null
  /**
   * Optional CS-side attachments (proof of payment screenshots, ID copies,
   * bank-transfer receipts, etc.). Each entry is a base64 data URL with a
   * short caption, captured by the CS agent on the order form.
   * Persisted as a JSONB column on `orders` — falls back gracefully when
   * the column is absent so deployments without the migration still work.
   */
  csAttachments?: CSAttachment[] | null
}

export interface CSAttachment {
  id: string
  url: string          // data URL (base64) or hosted URL
  caption: string      // freeform short label, e.g. "إيصال تحويل بنكي"
  uploadedBy: string   // user.name at upload time
  uploadedAt: string   // ISO timestamp
}

export interface OrderItemRecord {
  id: string
  orderId: string
  productId: string
  quantity: number
  weightGrams: number
  unitPrice: number
  lineTotal: number
  specialInstructions: string
  createdAt: string
  /**
   * Snapshot of the CS-entered quantity, captured the first time the branch
   * amends it. `null` means quantity has never been changed by the branch.
   */
  originalQuantity?: number | null
  /**
   * Snapshot of the CS-entered weight (grams), captured the first time the
   * branch amends the weighed value on a weight-mode line. `null` means
   * weight has never been changed by the branch.
   */
  originalWeightGrams?: number | null
  /**
   * Snapshot of the product's base price (per-piece for unit mode, per-kg for
   * weight mode) captured when the order was placed. Locks the price the
   * customer committed to so subsequent product re-pricing does not mutate
   * historical orders. `null` on pre-migration rows.
   */
  basePriceSnapshot?: number | null
  /**
   * Snapshot of the product's offer price (per-piece or per-kg) at order
   * placement. `null` when the product had no offer, or on pre-migration rows.
   */
  offerPriceSnapshot?: number | null
  /**
   * True for a one-off, per-order line with no catalog product behind it
   * (e.g. a bespoke cut or a favor requested by a specific customer). Never
   * write these back into `products` — they exist ONLY on this order.
   * `productId` is null for these rows (column made nullable by
   * data/custom-items-and-manual-discount-migration.sql).
   */
  isCustomItem?: boolean | null
  /** Free-text name for a custom item (required when isCustomItem is true). */
  customItemName?: string | null
  /**
   * Optional CS quick-adjust percentage applied on top of the catalogue
   * price for a REGULAR (non-custom) line — e.g. +10 for a 10% surcharge,
   * -5 for a small negotiated discount on that one line. Purely a display/
   * audit-trail record: the actual `unitPrice` already reflects the
   * adjusted price (computed client-side); this field lets CS/Admin see
   * WHY a line's price differs from the catalogue price.
   */
  priceAdjustmentPct?: number | null
  /** Required-in-UI free-text reason when priceAdjustmentPct is set. */
  priceAdjustmentReason?: string | null
}

export interface OrderDeliveryRecord {
  id: string
  orderId: string
  deliveryStatus: 'لم يخرج بعد' | 'جاهز' | 'في الطريق' | 'تم التوصيل'
  branchComments: string
  productPhotos: string[]
  invoicePhoto: string
  deliveredAt: string | null
  /**
   * Stage-transition timestamps (UTC ISO). All optional so deployments
   * that haven't run `data/delivery-timing-migration.sql` still work.
   * Each is set the FIRST time the order reaches that stage and is never
   * overwritten, so we can compute average time-in-stage cleanly.
   */
  acceptedAt?: string | null      // first move off "لم يخرج بعد"
  readyAt?: string | null         // first time at "جاهز"
  outForDeliveryAt?: string | null // first time at "في الطريق"
  updatedBy: string
  updatedAt: string
}

export interface EditHistoryRecord {
  id: string
  entityType: 'order' | 'delivery' | 'product'
  entityId: string
  orderId: string | null
  action: 'created' | 'updated' | 'deleted' | 'status_changed'
  changedBy: string
  changedAt: string
  summary: string
  details: Record<string, unknown>
}

export interface TaskRecord {
  id: string
  title: string
  description: string
  assignedTo: 'رنا' | 'مى' | 'ميرنا' | 'أمل'
  linkedOrderId: string | null
  linkedCustomerId?: string | null
  source?: string
  status: 'جديدة' | 'قيد الإنجاز' | 'مكتملة' | 'معلقة'
  priority: 'منخفضة' | 'متوسطة' | 'عالية'
  dueDate: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface DeliveryZoneRecord {
  id: string
  zone: number
  area: string
  subArea: string
  averageDistanceKm: number
  deliveryCost: number
  customerDeliveryFee: number
  freeDeliveryValue: number
  createdAt: string
  updatedAt: string
}

export interface AdahiOrderItemRecord {
  id: string
  productName: string
  quantity: number
  unitPrice: number
  lineTotal: number
}

export interface AdahiOrderRecord {
  id: string
  seasonLabel: string
  orderDate: string
  orderTime: string
  orderReceiver: string
  orderMethod: string
  customerId: string
  customerName: string
  phone: string
  deliveryAddressId: string
  addressLabel: string
  deliveryArea: string
  subArea?: string
  streetAddress: string
  googleMapsLink: string
  items: AdahiOrderItemRecord[]
  subtotal: number
  paidAmount: number
  remainingAmount: number
  collectionPercent: number
  slaughterDay: 'اليوم الأول' | 'اليوم الثاني'
  cuttingDetails: string
  cleanOffal: boolean
  hasDelivery: boolean
  willWitnessSacrifice: boolean
  notes: string
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface LookupValueRecord {
  id: string
  label: string
  isActive: boolean
  sortOrder: number
  createdAt: string
  updatedAt: string
  // Optional nested lookups. Used only by `complaintReasons` today to give
  // each parent reason (الجودة / التوصيل / ...) a list of specific
  // sub-reasons the CS agent must pick from once the parent is chosen.
  // Every other lookup category ignores this field — it stays undefined and
  // costs nothing on the wire.
  subReasons?: LookupValueRecord[]
  // Optional: the value pre-selected on a NEW order form (at most one per
  // list). Omitted entirely when false so it costs nothing on the wire.
  isDefault?: boolean
}

export interface AgentNoticeRecord {
  message: string
  type: 'info' | 'promo' | 'warning' | 'success'
  isActive: boolean
  updatedAt: string
}

export interface DailyBriefingRecord {
  id: string
  authorName: string
  authorRole: 'admin' | 'cs'
  message: string
  type: 'announcement' | 'alert' | 'workingHours' | 'general'
  priority: 'low' | 'medium' | 'high'
  isCompleted: boolean
  createdAt: string
  updatedAt: string
}

export interface ComplaintCommentRecord {
  id: string
  authorName: string
  text: string
  createdAt: string
}

// Same shape/pattern as orders' CSAttachment: base64 data URL, compressed
// client-side before upload. Lives in its OWN lazy-loaded column (never in
// COMPLAINT_COLUMNS) — see /api/complaints/[id]/attachments.
export interface ComplaintAttachmentRecord {
  id: string
  url: string
  caption?: string
  uploadedBy: string
  uploadedAt: string
}

export interface ComplaintRecord {
  id: string
  ticketNumber: string
  channel: string
  subject: string
  description: string
  reason: string
  // Optional child of `reason`. Populated when the parent reason has a
  // configured list of sub-reasons in order settings. Nullable so historical
  // complaints created before the two-level hierarchy stay valid.
  subReason?: string | null
  status: 'open' | 'in-progress' | 'closed'
  priority: 'low' | 'medium' | 'high'
  customerId: string | null
  customerName: string | null
  customerPhone: string | null
  linkedOrderId: string | null
  // `assignedTo` = متلقي الشكوى — the CS agent handling the ticket.
  assignedTo: string
  // `complaintOwner` = المسؤول عن الشكوى — the department responsible for
  // the underlying issue (فرع/مصنع/مبيعات/ديليفري). Distinct from
  // `assignedTo`. Nullable so historical complaints stay valid. Options are
  // admin-editable in Order Settings → المسؤول عن الشكوى.
  complaintOwner?: string | null
  // Recorded once the ticket is closed — one of the admin-editable options
  // in Order Settings → إجراء إغلاق التذكرة (e.g. تم التعامل مع العميل).
  closureAction?: string | null
  createdBy: string
  compensationAmount: number
  productIds: string[]
  comments: ComplaintCommentRecord[]
  // Capped at 5, lazy-loaded on demand — never part of COMPLAINT_COLUMNS or
  // the default list/detail fetch (same egress-safe pattern as csAttachments).
  attachments?: ComplaintAttachmentRecord[]
  openedAt: string
  closedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface ProductRecord {
  id: string
  productName: string
  category?: string
  productCategory?: string
  unit?: string
  unitPrice: number
  offerPrice?: number
  basePrice?: number
  buyingPrice?: number
  imageUrl?: string
  barcode?: string
  packagingType?: string
  isActive: boolean
  isTargeted?: boolean
  /**
   * 'unit' (default) = sold per piece at fixed price (`basePrice`).
   * 'weight' = sold per kilogram; `basePrice` is interpreted as price per kg
   * and the line total is computed from the actual weighed amount.
   */
  pricingMode?: 'unit' | 'weight'
  createdAt: string
  updatedAt: string
}

// Preferred display order for product categories.
// This is the SINGLE SOURCE OF TRUTH — the admin products dropdown
// imports from here, sorting uses categoryRank() below, and any future
// "manage categories" settings UI should read/write this list.
// To add a new category in the future, append (or insert) an entry here.
export const PRODUCT_CATEGORY_ORDER: string[] = [
  'لحم فريش',
  'لحوم لذيذة',
  'لحم فريش متبل على التسوية',
  'لحم ضاني',
  'قطعيات بلاد مختلفة',
  'دواجن فريش',
  'دواجن لذيذة',
  'دواجن فريش متبلة على التسوية',
  'مقبلات وأصناف جانبية',
  'وجبات للحيوانات الأليفة',
  'عسل',
  'بيض',
  'اخشاب شوي',
  'البقالة',
  'خضروات مجمدة',
]

const normalizeCategory = (c: string) => (c || '').replace(/\s+/g, ' ').trim()

export const categoryRank = (category?: string): number => {
  const c = normalizeCategory(category || '')
  if (!c) return Number.MAX_SAFE_INTEGER
  const idx = PRODUCT_CATEGORY_ORDER.findIndex((x) => normalizeCategory(x) === c)
  return idx === -1 ? Number.MAX_SAFE_INTEGER - 1 : idx
}

export const compareCategories = (a?: string, b?: string): number => {
  const ra = categoryRank(a)
  const rb = categoryRank(b)
  if (ra !== rb) return ra - rb
  // Same rank (both unknown or both empty) → fall back to alphabetical (Arabic locale)
  return normalizeCategory(a || '').localeCompare(normalizeCategory(b || ''), 'ar')
}

export interface RetentionStageConfig {
  days: number
  action: 'off' | 'notify' | 'task'
  assignedTo: 'auto' | 'رنا' | 'مى' | 'ميرنا' | 'أمل'
  /** Days to wait after a previous auto-followup task is completed before
   *  re-triggering this stage for the same customer. Prevents spam loops
   *  when a customer is talked to but still hasn't ordered. */
  cooldownDays?: number
}

export interface RetentionConfig {
  agentIds?: string[]
  /** Master switch — when false the whole retention engine stays silent. */
  enabled?: boolean
  stage1: RetentionStageConfig
  stage2: RetentionStageConfig
  stage3: RetentionStageConfig
  /** Rules for the CS "اتصل بهم اليوم" queue (see lib/retentionQueue). */
  queue?: { minStage: 1 | 2 | 3; minSpend: number; dailySize: number }
  /** WhatsApp message templates for the CS queue ({name} {agent} {days} {product} {complaint}). */
  messages?: { winback: string; complaint: string }
  /** What a CS agent can log after contacting a customer (see lib/retentionQueue). */
  actions?: Array<{ key: string; label: string; reached: boolean; nextCallDays: number; askReason: boolean; stopFollowUp: boolean }>
}

export const DEFAULT_RETENTION_CONFIG: RetentionConfig = {
  enabled: true,
  stage1: { days: 30, action: 'notify', assignedTo: 'auto', cooldownDays: 14 },
  stage2: { days: 60, action: 'task',   assignedTo: 'auto', cooldownDays: 21 },
  stage3: { days: 90, action: 'task',   assignedTo: 'auto', cooldownDays: 30 },
}

export interface LoyaltyTierConfig {
  name: string
  threshold: number
  icon?: string
  color?: string
}

export interface LoyaltyConfig {
  mode: 'orders' | 'revenue'
  tiers: LoyaltyTierConfig[]
}

// A named price/stock list mapped to one or more order types. 'online' is
// the built-in default (Online + App) and is backed by products.basePrice/
// offerPrice/stockStatus/stockQuantity directly. Any other catalogue's
// prices+stock live in the product_prices table, keyed by (productId, key).
export interface CatalogueRecord {
  key: string
  label: string
  orderTypes: string[]
  isActive: boolean
  sortOrder: number
}

export interface OrderSettingsRecord {
  orderReceivers: LookupValueRecord[]
  orderMethods: LookupValueRecord[]
  customerSources: LookupValueRecord[]
  orderTypes: LookupValueRecord[]
  paymentMethods: LookupValueRecord[]
  orderStatuses: LookupValueRecord[]
  complaintChannels: LookupValueRecord[]
  complaintReasons: LookupValueRecord[]
  complaintOwners: LookupValueRecord[]
  complaintClosureActions: LookupValueRecord[]
  monthlyCompensationBudget: number
  monthlyTargetedUnitsGoal: number
  slaHours: number
  agentNotice: AgentNoticeRecord
  retention?: RetentionConfig
  loyalty?: LoyaltyConfig
  autoActivateThreshold?: number
  autoActivateEnabled?: boolean
  catalogues?: CatalogueRecord[]
  /** Tier 1 "Customer Intelligence" scoring formulas — see src/lib/customerIntelligence.ts. */
  customerIntelligence?: CustomerIntelligenceConfig
  /**
   * "Mega Order" reporting threshold (EGP). An order counts as mega when its
   * value net of discounts (voucher `discountAmount` + B2B
   * `manualDiscountAmount`) but NOT wallet credit, and excluding
   * `deliveryFee`, is >= this threshold. See `get_mega_orders_summary`
   * Postgres function (data/mega-orders-migration.sql) which implements the
   * exact formula server-side for the /api/reports/mega-orders endpoint.
   */
  megaOrderThreshold?: number
}

const DEFAULT_ORDER_RECEIVERS = ['رنا', 'مى', 'ميرنا', 'أمل']
const DEFAULT_ORDER_METHODS = ['FB', 'Call', 'App', 'WhatsApp', 'B2B', 'W.S']
const DEFAULT_ORDER_TYPES = ['B2B', 'Online', 'Instashop', 'App']
const DEFAULT_PAYMENT_METHODS = ['Instapay', 'Cash', 'Visa', 'Credit']
// 'مؤجل' removed going forward (no longer offered as a selectable status) —
// historical orders already set to 'مؤجل' are untouched and still render
// fine (see orderStatus FieldSelect fallback in OrderForm.tsx + the type
// union below, both of which still include it for that reason).
const DEFAULT_ORDER_STATUSES = ['تم', 'لاغي', 'حجز']
const DEFAULT_COMPLAINT_CHANNELS = ['Instashop', 'App', 'Branch', 'Breadfast']
const DEFAULT_COMPLAINT_OWNERS = ['فرع', 'مصنع', 'مبيعات', 'ديليفري']
const DEFAULT_COMPLAINT_CLOSURE_ACTIONS = ['تم التعامل مع العميل', 'اعتراض العميل', 'تم تعويض العميل']

// Default catalogues: Online+App share one price/stock list; Instashop and
// B2B each get their own. Admin can rename, remap order types, or add more
// via /admin/settings/catalogues — no code change needed for a new one.
const DEFAULT_CATALOGUES: CatalogueRecord[] = [
  { key: 'online', label: 'أونلاين / تطبيق', orderTypes: ['Online', 'App'], isActive: true, sortOrder: 1 },
  { key: 'instashop', label: 'إنستاشوب', orderTypes: ['Instashop'], isActive: true, sortOrder: 2 },
  { key: 'b2b', label: 'B2B', orderTypes: ['B2B'], isActive: true, sortOrder: 3 },
]

// Two-level default for complaint reasons. Each parent maps to a list of
// specific sub-reasons the CS agent picks from once the parent is chosen.
// Admin can edit both levels in Order Settings → Complaint Reasons.
const DEFAULT_COMPLAINT_REASON_TREE: Array<{ label: string; subReasons: string[] }> = [
  { label: 'الجودة', subReasons: ['تالف', 'تغير في الطعم'] },
  {
    label: 'التوصيل',
    subReasons: [
      'تأخير',
      'أسلوب غير لائق',
      'عدم إحضار ماكينة فيزا',
      'عدم الالتزام بالنظافة الشخصية',
    ],
  },
  {
    label: 'التغليف',
    subReasons: [
      'أكياس بها دم أو تغليف مفتوح',
      'منتج مفكوك من التجميد',
      'خطأ في نوع التغليف',
      'الليبل غير مطابق للفاتورة',
      'عدم توضيح تاريخ الصلاحية',
      'تاريخ إنتاج قديم',
    ],
  },
  {
    label: 'عدم الالتزام بتفاصيل الطلب',
    subReasons: [
      'خطأ بالفاتورة',
      'خطأ في الطلب',
      'منتج ناقص',
      'تغيير غير مصرح به',
      'وصول منتج بدلا من المنتج المطلوب',
    ],
  },
  {
    label: 'المبيعات',
    subReasons: [
      'أسلوب غير لائق',
      'خطأ في تسجيل أو صياغة الطلب',
      'تأخير في الرد',
    ],
  },
  { label: 'الفرع', subReasons: ['سوء التعامل', 'عدم النظافة'] },
  {
    label: 'التطبيق',
    subReasons: [
      'عدم مطابقة الصور للمنتج',
      'معلومات غير واضحة بالشكل الكافي',
    ],
  },
  {
    label: 'تغيير في المواصفات',
    subReasons: [
      'وجود شعر أو ريش أو عدم النظافة',
      'هدر مرتفع',
      'تقطيع غير متناسق',
      'المنتج يشد أثناء التسوية',
      'يفك في الزيت',
      'زفارة',
      'نسبة دهن مرتفعة',
      'تغير في اللون أو الرائحة',
      'منتج تالف',
      'عدم الالتزام بالمواصفات القياسية',
    ],
  },
]
const DEFAULT_CUSTOMER_SOURCES = [
  'Facebook',
  'Instashop',
  'Google',
  'Breadfast',
  'Friend',
  'Branch',
  'Family',
  'Instagram',
  'Play Store',
  'Ad',
  'GoodsMart',
  'Other',
]

function defaultsToLookupRows(values: string[]): LookupValueRecord[] {
  const now = new Date().toISOString()
  return values.map((label, idx) => ({
    id: generateId('lookup'),
    label,
    isActive: true,
    sortOrder: idx + 1,
    createdAt: now,
    updatedAt: now,
  }))
}

// Convert the two-level complaint-reason default tree into LookupValueRecord[]
// with nested subReasons populated. Used only on first boot / when the
// complaintReasons setting has never been persisted.
function defaultsToComplaintReasonTree(): LookupValueRecord[] {
  const now = new Date().toISOString()
  return DEFAULT_COMPLAINT_REASON_TREE.map((parent, idx) => ({
    id: generateId('lookup'),
    label: parent.label,
    isActive: true,
    sortOrder: idx + 1,
    createdAt: now,
    updatedAt: now,
    subReasons: parent.subReasons.map((childLabel, cIdx) => ({
      id: generateId('lookup'),
      label: childLabel,
      isActive: true,
      sortOrder: cIdx + 1,
      createdAt: now,
      updatedAt: now,
    })),
  }))
}

function defaultOrderSettings(): OrderSettingsRecord {
  return {
    orderReceivers: defaultsToLookupRows(DEFAULT_ORDER_RECEIVERS),
    orderMethods: defaultsToLookupRows(DEFAULT_ORDER_METHODS),
    customerSources: defaultsToLookupRows(DEFAULT_CUSTOMER_SOURCES),
    orderTypes: defaultsToLookupRows(DEFAULT_ORDER_TYPES),
    paymentMethods: defaultsToLookupRows(DEFAULT_PAYMENT_METHODS),
    orderStatuses: defaultsToLookupRows(DEFAULT_ORDER_STATUSES),
    complaintChannels: defaultsToLookupRows(DEFAULT_COMPLAINT_CHANNELS),
    complaintReasons: defaultsToComplaintReasonTree(),
    complaintOwners: defaultsToLookupRows(DEFAULT_COMPLAINT_OWNERS),
    complaintClosureActions: defaultsToLookupRows(DEFAULT_COMPLAINT_CLOSURE_ACTIONS),
    monthlyCompensationBudget: 5000,
    monthlyTargetedUnitsGoal: 0,
    slaHours: 4,
    agentNotice: {
      message: '',
      type: 'info',
      isActive: false,
      updatedAt: new Date().toISOString(),
    },
    retention: DEFAULT_RETENTION_CONFIG,
    autoActivateThreshold: 3,
    autoActivateEnabled: true,
    megaOrderThreshold: 3000,
    catalogues: DEFAULT_CATALOGUES,
    customerIntelligence: DEFAULT_CUSTOMER_INTELLIGENCE_CONFIG,
  }
}

export function normalizeLookupRows(rows: unknown): LookupValueRecord[] {
  if (!Array.isArray(rows)) return []

  const now = new Date().toISOString()
  return rows
    .map((row, idx) => {
      const source = row as Partial<LookupValueRecord>
      const label = String(source.label || '').trim()
      if (!label) return null

      return {
        id: source.id || generateId('lookup'),
        label,
        isActive: source.isActive !== false,
        sortOrder: Number(source.sortOrder) || idx + 1,
        createdAt: source.createdAt || now,
        updatedAt: now,
        ...(source.isDefault === true ? { isDefault: true } : {}),
      }
    })
    .filter((row): row is LookupValueRecord => Boolean(row))
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((row, idx) => ({ ...row, sortOrder: idx + 1 }))
}

// Same as `normalizeLookupRows` but recursively normalizes any nested
// `subReasons` on each row. Used for `complaintReasons` where each parent
// reason carries its own list of specific sub-reasons. Rows without a
// `subReasons` array keep the field omitted so we don't pay bytes on the
// wire for empty arrays.
export function normalizeLookupRowsWithSubReasons(
  rows: unknown,
): LookupValueRecord[] {
  if (!Array.isArray(rows)) return []

  const now = new Date().toISOString()
  return rows
    .map((row, idx) => {
      const source = row as Partial<LookupValueRecord>
      const label = String(source.label || '').trim()
      if (!label) return null

      const rawSub = (source as any).subReasons
      const subReasons =
        Array.isArray(rawSub) && rawSub.length > 0
          ? normalizeLookupRows(rawSub)
          : undefined

      const base: LookupValueRecord = {
        id: source.id || generateId('lookup'),
        label,
        isActive: source.isActive !== false,
        sortOrder: Number(source.sortOrder) || idx + 1,
        createdAt: source.createdAt || now,
        updatedAt: now,
      }
      return subReasons && subReasons.length > 0
        ? { ...base, subReasons }
        : base
    })
    .filter((row): row is LookupValueRecord => Boolean(row))
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((row, idx) => ({ ...row, sortOrder: idx + 1 }))
}

function defaultDeliveryZones(): DeliveryZoneRecord[] {
  // Empty by default — admin seeds the table via CSV import or the admin UI.
  return []
}

export function generateId(prefix: string) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
}

export function normalizePhone(phone: string) {
  return (phone || '').replace(/\s+/g, '').trim()
}

export function formatDateDDMMYY(dateISO: string) {
  const date = new Date(dateISO)
  const dd = String(date.getDate()).padStart(2, '0')
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const yy = String(date.getFullYear()).slice(-2)
  return `${dd}${mm}${yy}`
}

export function toOrderTypeSlug(orderType: string) {
  return orderType.toLowerCase()
}

export async function generateAppOrderNo(orderDate: string, orderType: string, orders: OrderRecord[]) {
  const dateKey = formatDateDDMMYY(orderDate)
  const typeSlug = toOrderTypeSlug(orderType)
  const countForDayType = orders.filter(
    (o) => formatDateDDMMYY(o.orderDate) === dateKey && o.orderType.toLowerCase() === typeSlug
  ).length
  return `${dateKey}${typeSlug}${countForDayType + 1}`
}

// ─── Customers ────────────────────────────────────────────────────────────────

// Paginate through a Supabase table to bypass the per-request row cap
// (commonly 1000) so growing tables don't silently drop rows from
// enrichment lookups and joins.
async function fetchAllRows<T = any>(
  table: string,
  orderBy?: { column: string; ascending: boolean },
): Promise<T[]> {
  const pageSize = 1000
  const all: T[] = []
  let from = 0
  while (true) {
    let q = supabase.from(table).select('*').range(from, from + pageSize - 1)
    if (orderBy) q = q.order(orderBy.column, { ascending: orderBy.ascending })
    const { data, error } = await q
    if (error) {
      console.error(`Error reading ${table}:`, error)
      return all
    }
    if (!data || data.length === 0) break
    all.push(...(data as T[]))
    if (data.length < pageSize) break
    from += pageSize
  }
  return all
}

// ─── Scoped fetch helpers (egress optimization) ──────────────────────────────
// Column allowlists — enumerate the fields client code actually consumes.
// Explicit allowlists (vs SELECT *) protect against future DB additions
// silently inflating the response and make it easy to strip heavy columns
// (photos, base64 blobs) from list views. Sourced from the record interfaces
// declared at the top of this file — keep them in sync when adding fields.
export const ORDER_COLUMNS = [
  'id', 'appOrderNo', 'orderDate', 'orderTime', 'orderType', 'orderReceiver',
  'orderMethod', 'customerType', 'customerSource', 'orderStatus', 'cancellationReason',
  'paymentMethod', 'customerId', 'deliveryAddressId', 'notes', 'followUp', 'followUpNotes',
  'subtotal', 'deliveryFee', 'orderTotal', 'createdBy', 'createdAt', 'updatedAt',
  'isScheduled', 'scheduledDate', 'scheduledTimeSlot', 'scheduledSpecificTime',
  'isPriority', 'priorityReason',
  'discountCode', 'discountAmount', 'netTotal', 'walletUsed',
  'manualDiscountType', 'manualDiscountValue', 'manualDiscountAmount', 'manualDiscountReason',
  'csAttachments',
].join(',')

// Phase 2H — same as ORDER_COLUMNS but WITHOUT the heavy `csAttachments`
// base64 blob. List endpoints (/api/orders GET dashboard, filters, exports)
// must NEVER return csAttachments — CS attachments are only rendered inside
// the single-order edit view, so paying for their egress on every dashboard
// poll was pure waste. Detail endpoints (/api/orders/[id], /api/branch/orders/[id])
// keep using ORDER_COLUMNS so the edit form can display them.
export const ORDER_COLUMNS_LIST = [
  'id', 'appOrderNo', 'orderDate', 'orderTime', 'orderType', 'orderReceiver',
  'orderMethod', 'customerType', 'customerSource', 'orderStatus', 'cancellationReason',
  'paymentMethod', 'customerId', 'deliveryAddressId', 'notes', 'followUp', 'followUpNotes',
  'subtotal', 'deliveryFee', 'orderTotal', 'createdBy', 'createdAt', 'updatedAt',
  'isScheduled', 'scheduledDate', 'scheduledTimeSlot', 'scheduledSpecificTime',
  'isPriority', 'priorityReason',
  'discountCode', 'discountAmount', 'netTotal', 'walletUsed',
  'manualDiscountType', 'manualDiscountValue', 'manualDiscountAmount', 'manualDiscountReason',
].join(',')

export const CUSTOMER_COLUMNS = [
  'id', 'phone', 'customerName', 'email', 'notes', 'wallet', 'createdAt', 'updatedAt',
  'status', 'statusReason', 'statusUpdatedAt', 'statusUpdatedBy',
  'doNotFollowUp', 'followUpSnoozeUntil',
].join(',')

export const ADDRESS_COLUMNS = [
  'id', 'customerId', 'addressLabel', 'area', 'subArea',
  'streetAddress', 'googleMapsLink', 'createdAt',
].join(',')

export const ORDER_ITEM_COLUMNS = [
  'id', 'orderId', 'productId', 'quantity', 'weightGrams', 'unitPrice', 'lineTotal',
  'specialInstructions', 'createdAt', 'originalQuantity', 'originalWeightGrams',
].join(',')

// Extended column set including price snapshots. Callers must use
// readOrderItemsByOrderIds() (which retries on missing-column errors) rather
// than passing this directly to fetchRowsIn — pre-migration DBs will error.
export const ORDER_ITEM_SNAPSHOT_COLUMNS = 'basePriceSnapshot,offerPriceSnapshot'

// Custom-item + price-adjustment columns added by
// data/custom-items-and-manual-discount-migration.sql. Fetched the same
// defensive way as ORDER_ITEM_SNAPSHOT_COLUMNS (separate best-effort query,
// merged by id) so a pre-migration DB still returns every base line item —
// it just won't have these extra fields yet.
export const ORDER_ITEM_CUSTOM_COLUMNS = 'isCustomItem,customItemName,priceAdjustmentPct,priceAdjustmentReason'

// Delivery columns — the "list" variant excludes the heavy productPhotos +
// invoicePhoto base64 fields. Only single-order detail views should ask for
// DELIVERY_COLUMNS_FULL. The stripped variant is used by dashboard list APIs.
export const DELIVERY_COLUMNS_LIST = [
  'id', 'orderId', 'deliveryStatus', 'branchComments', 'deliveredAt',
  'updatedBy', 'updatedAt', 'acceptedAt', 'readyAt', 'outForDeliveryAt',
].join(',')

export const DELIVERY_COLUMNS_FULL = [
  DELIVERY_COLUMNS_LIST,
  'productPhotos', 'invoicePhoto',
].join(',')

// Products — minimal set consumed by order/item enrichment. Other product
// routes still SELECT * (via the local readProducts() helper in their files).
export const PRODUCT_COLUMNS = [
  'id', 'productName', 'productCategory', 'pricingMode', 'basePrice', 'offerPrice',
].join(',')

// Complaints — all fields from ComplaintRecord. `comments` is a jsonb array
// that can grow large on chatty tickets, but callers (dashboard list + bell)
// need at least the count so we keep it in the default allowlist.
export const COMPLAINT_COLUMNS = [
  'id', 'ticketNumber', 'channel', 'subject', 'description', 'reason', 'subReason',
  'status', 'priority',
  'customerId', 'customerName', 'customerPhone', 'linkedOrderId',
  'assignedTo', 'complaintOwner', 'closureAction', 'createdBy', 'compensationAmount', 'productIds',
  'comments', 'openedAt', 'closedAt', 'createdAt', 'updatedAt',
].join(',')

// Fetch only rows whose `column` value is in the given id list, chunked to
// stay under Supabase's PostgREST `in()` URL length limit. Deduplicates ids
// and skips the query entirely when the list is empty. Used by hot enrichment
// paths (/api/orders GET, /api/branch/orders/[id] GET) to avoid reading the
// entire lookup tables just to hydrate a small window of orders.
export async function fetchRowsIn<T = any>(
  table: string,
  column: string,
  values: string[],
  columns: string = '*',
): Promise<T[]> {
  const uniq = Array.from(new Set(values.filter((v) => v != null && v !== '')))
  if (uniq.length === 0) return []
  // 200 ids per chunk keeps the encoded URL well under typical 8 KB limits.
  const chunkSize = 200
  const all: T[] = []
  for (let i = 0; i < uniq.length; i += chunkSize) {
    const chunk = uniq.slice(i, i + chunkSize)
    const { data, error } = await supabase
      .from(table)
      .select(columns)
      .in(column, chunk)
    if (error) {
      console.error(`Error reading ${table} by ${column}:`, error)
      continue
    }
    if (data && data.length) all.push(...(data as T[]))
  }
  return all
}

// Named helpers alongside the existing full-table readers. The full-table
// versions (readCustomers/readAddresses/readOrderItems/readOrderDelivery) are
// still used by other API routes and MUST remain in place. Each scoped helper
// now applies its column allowlist by default; callers that need every column
// (rare — writes handled directly) can pass '*' explicitly.
export async function readCustomersByIds(
  ids: string[],
  columns: string = CUSTOMER_COLUMNS,
): Promise<CustomerRecord[]> {
  return fetchRowsIn<CustomerRecord>('customers', 'id', ids, columns)
}

export async function readAddressesByIds(
  ids: string[],
  columns: string = ADDRESS_COLUMNS,
): Promise<CustomerAddressRecord[]> {
  return fetchRowsIn<CustomerAddressRecord>('customer_addresses', 'id', ids, columns)
}

export async function readOrderItemsByOrderIds(
  orderIds: string[],
  columns: string = ORDER_ITEM_COLUMNS,
): Promise<OrderItemRecord[]> {
  // SAFETY: the primary line-item read must NEVER be enriched with the
  // price-snapshot / custom-item columns in a way that can drop base rows —
  // those columns may not exist yet on this Supabase instance and any error
  // (Postgres 42703 OR PostgREST PGRST204 "Could not find the '…' column of
  // '…' in the schema cache") must fall back to a base-only-safe read
  // instead of losing line items from the UI.
  const wantsEnrichment = columns === ORDER_ITEM_COLUMNS

  // Fast path — the common case once both migrations have run: ONE combined
  // query per 200-id chunk selecting base + snapshot + custom columns
  // together, instead of three separate round trips against the same rows
  // (previously: base by orderId, then snapshot by id, then custom by id —
  // a 3x request multiplier on order_items, our highest-volume table). If
  // the combined select errors for ANY reason (e.g. a migration hasn't run
  // yet on this DB) we fall straight through to the legacy three-step dance
  // below, which is proven safe pre-migration.
  if (wantsEnrichment) {
    const uniqOrderIds = Array.from(new Set(orderIds.filter((v) => v != null && v !== '')))
    if (uniqOrderIds.length > 0) {
      try {
        const combinedColumns = `${ORDER_ITEM_COLUMNS},${ORDER_ITEM_SNAPSHOT_COLUMNS},${ORDER_ITEM_CUSTOM_COLUMNS}`
        const chunkSize = 200
        const all: any[] = []
        for (let i = 0; i < uniqOrderIds.length; i += chunkSize) {
          const chunk = uniqOrderIds.slice(i, i + chunkSize)
          const { data, error } = await supabase
            .from('order_items')
            .select(combinedColumns)
            .in('orderId', chunk)
          if (error) throw error
          all.push(...(data || []))
        }
        return all.map((row) => ({
          ...row,
          basePriceSnapshot: row.basePriceSnapshot != null ? Number(row.basePriceSnapshot) : null,
          offerPriceSnapshot: row.offerPriceSnapshot != null ? Number(row.offerPriceSnapshot) : null,
          priceAdjustmentPct: row.priceAdjustmentPct != null ? Number(row.priceAdjustmentPct) : null,
          isCustomItem: row.isCustomItem ?? null,
          customItemName: row.customItemName ?? null,
          priceAdjustmentReason: row.priceAdjustmentReason ?? null,
        })) as OrderItemRecord[]
      } catch {
        // One or both migrations not applied yet (or any other error) —
        // fall through to the legacy per-column-group fetch below.
      }
    }
  }

  // Legacy path (fallback for pre-migration DBs, or callers that passed a
  // custom column set): fetch base rows, then best-effort merge snapshot
  // and custom columns in separately, never letting either failure drop a
  // base row.
  const baseRows = await fetchRowsIn<OrderItemRecord>('order_items', 'orderId', orderIds, columns)
  if (baseRows.length === 0) return baseRows
  // If caller asked for a custom column set we assume they know what they
  // want and don't add snapshots on top.
  if (!wantsEnrichment) return baseRows
  const ids = baseRows.map((r) => r.id).filter(Boolean)
  if (ids.length === 0) return baseRows
  const chunkSize = 200

  let rows = baseRows
  try {
    const snapshotMap = new Map<string, { basePriceSnapshot: number | null; offerPriceSnapshot: number | null }>()
    for (let i = 0; i < ids.length; i += chunkSize) {
      const chunk = ids.slice(i, i + chunkSize)
      const { data, error } = await supabase
        .from('order_items')
        .select(`id,${ORDER_ITEM_SNAPSHOT_COLUMNS}`)
        .in('id', chunk)
      if (error) {
        // Column not yet migrated (or any other error) — silently give up
        // on snapshots for the WHOLE call. Never let this affect base rows.
        rows = baseRows
        throw error
      }
      for (const row of (data || []) as any[]) {
        if (row?.id) {
          snapshotMap.set(row.id, {
            basePriceSnapshot: row.basePriceSnapshot != null ? Number(row.basePriceSnapshot) : null,
            offerPriceSnapshot: row.offerPriceSnapshot != null ? Number(row.offerPriceSnapshot) : null,
          })
        }
      }
    }
    rows = baseRows.map((r) => {
      const snap = snapshotMap.get(r.id)
      return snap ? { ...r, ...snap } : r
    })
  } catch {
    rows = baseRows
  }

  // Separate best-effort merge for the custom-item/price-adjustment columns
  // (independent migration from the snapshot columns above) — same
  // never-fail-the-base-rows guarantee.
  try {
    const customMap = new Map<string, {
      isCustomItem: boolean | null
      customItemName: string | null
      priceAdjustmentPct: number | null
      priceAdjustmentReason: string | null
    }>()
    for (let i = 0; i < ids.length; i += chunkSize) {
      const chunk = ids.slice(i, i + chunkSize)
      const { data, error } = await supabase
        .from('order_items')
        .select(`id,${ORDER_ITEM_CUSTOM_COLUMNS}`)
        .in('id', chunk)
      if (error) throw error
      for (const row of (data || []) as any[]) {
        if (row?.id) {
          customMap.set(row.id, {
            isCustomItem: row.isCustomItem ?? null,
            customItemName: row.customItemName ?? null,
            priceAdjustmentPct: row.priceAdjustmentPct != null ? Number(row.priceAdjustmentPct) : null,
            priceAdjustmentReason: row.priceAdjustmentReason ?? null,
          })
        }
      }
    }
    return rows.map((r) => {
      const extra = customMap.get(r.id)
      return extra ? { ...r, ...extra } : r
    })
  } catch {
    return rows
  }
}

export async function readOrderDeliveryByOrderIds(
  orderIds: string[],
  columns: string = DELIVERY_COLUMNS_FULL,
): Promise<OrderDeliveryRecord[]> {
  return fetchRowsIn<OrderDeliveryRecord>('order_delivery', 'orderId', orderIds, columns)
}

export async function readProductsByIds(
  ids: string[],
  columns: string = PRODUCT_COLUMNS,
): Promise<any[]> {
  return fetchRowsIn<any>('products', 'id', ids, columns)
}

export interface RefreshableOrderItem {
  id: string
  productId: string
  quantity: number
  weightGrams: number
  unitPrice?: number | null
  lineTotal?: number | null
  basePriceSnapshot?: number | null
  offerPriceSnapshot?: number | null
}

/** True once a حجز (reserved) order's scheduledDate has arrived (today or
 * earlier, Cairo time) — meaning it's being executed/delivered now and its
 * frozen price should be refreshed to reflect today, not the reservation day. */
export function isDueForPriceRefresh(orderStatus: string, scheduledDate: string | null | undefined): boolean {
  if (orderStatus !== 'حجز' || !scheduledDate) return false
  return scheduledDate <= cairoDateString()
}

/**
 * Recompute + persist basePriceSnapshot/offerPriceSnapshot AND the derived
 * unitPrice/lineTotal for a reserved order's line items using CURRENT
 * catalogue prices — scoped strictly to THIS order's own product ids (never
 * a catalogue-wide scan). Catalogue is re-resolved from the order's CURRENT
 * orderType, so a rescheduled/edited order re-prices against the right LOB.
 * Used by both the automatic past-scheduledDate check (order detail GETs)
 * and the manual "تحديث الأسعار" button.
 *
 * unitPrice/lineTotal MUST move together with the snapshot — they drive the
 * order's subtotal/total, and leaving them frozen while only the "السعر"/
 * "سعر البرومو" display columns update was the original bug this fixes.
 * Weight-priced products keep unitPrice = effective price-per-kg × the
 * item's existing weightGrams (mirrors the client's WeightKgInput math);
 * unit-priced products just take the effective per-unit price directly.
 *
 * A product that no longer exists (deleted) keeps its prior snapshot AND
 * prior unitPrice/lineTotal untouched — we never null out or reprice a line
 * the branch/customer already agreed to just because the catalogue lookup
 * came back empty. Only rows whose values actually changed are written.
 */
export async function refreshOrderItemPriceSnapshots(
  orderItemsForOrder: RefreshableOrderItem[],
  orderType: string,
  catalogues: CatalogueEntry[],
): Promise<RefreshableOrderItem[]> {
  if (orderItemsForOrder.length === 0) return orderItemsForOrder

  const catalogueKey = resolveCatalogueKey(orderType, catalogues)
  const productIds = Array.from(new Set(orderItemsForOrder.map((i) => i.productId).filter(Boolean)))
  if (productIds.length === 0) return orderItemsForOrder

  const productRows = await readProductsByIds(productIds, PRODUCT_COLUMNS)
  const productById = new Map<string, any>(productRows.map((p) => [p.id, p]))

  const nonOnlinePricesById = new Map<string, { basePrice: number | null; offerPrice: number | null }>()
  if (catalogueKey !== ONLINE_CATALOGUE_KEY) {
    const { data: priceRows } = await supabase
      .from('product_prices')
      .select('productId, basePrice, offerPrice')
      .in('productId', productIds)
      .eq('catalogueKey', catalogueKey)
    for (const row of priceRows || []) {
      nonOnlinePricesById.set((row as any).productId, {
        basePrice: (row as any).basePrice ?? null,
        offerPrice: (row as any).offerPrice ?? null,
      })
    }
  }

  const writes: Array<{
    id: string
    basePriceSnapshot: number | null
    offerPriceSnapshot: number | null
    unitPrice: number
    lineTotal: number
  }> = []
  const refreshed = orderItemsForOrder.map((item) => {
    const product = productById.get(item.productId)
    // Deleted/missing product — keep the last known snapshot + price. This
    // also naturally covers custom (catalog-less) items: their productId is
    // null/empty, so productIds.filter(Boolean) above never looked them up
    // and product is always undefined here — their manually-entered price
    // is never touched by a catalogue refresh.
    if (!product) return item

    const nextBase = catalogueKey === ONLINE_CATALOGUE_KEY
      ? catalogueBasePrice(product, catalogueKey)
      : (nonOnlinePricesById.get(item.productId)?.basePrice ?? null)
    // Not (yet) priced for this catalogue — keep the last known snapshot
    // rather than wiping it out.
    if (nextBase == null) return item

    const offerRaw = catalogueKey === ONLINE_CATALOGUE_KEY
      ? catalogueOfferPrice(product, catalogueKey)
      : (nonOnlinePricesById.get(item.productId)?.offerPrice ?? null)
    const nextOffer = offerRaw != null && offerRaw > 0 ? offerRaw : null

    const effectivePrice = nextOffer != null && nextOffer > 0 && nextOffer < nextBase ? nextOffer : nextBase
    const isWeightMode = product.pricingMode === 'weight'
    const nextUnitPrice = isWeightMode
      ? Math.round(effectivePrice * ((Number(item.weightGrams) || 0) / 1000) * 100) / 100
      : effectivePrice
    const nextLineTotal = (Number(item.quantity) || 0) * nextUnitPrice

    // B2B/negotiated manual override detection: compare the item's CURRENT
    // unitPrice against what the OLD snapshot (basePriceSnapshot/
    // offerPriceSnapshot) would itself compute. If they differ, a human
    // typed a custom سعر الوحدة that doesn't match the catalogue formula —
    // most commonly a B2B negotiated price. That manual price must never be
    // silently overwritten back to سعر البرومو by this auto-refresh; only
    // the base/offer snapshot (reference display values) move, so the
    // negotiated unitPrice/lineTotal the customer agreed to stays intact.
    const oldEffectivePrice =
      item.offerPriceSnapshot != null && item.offerPriceSnapshot > 0 &&
      (item.basePriceSnapshot == null || item.offerPriceSnapshot < item.basePriceSnapshot)
        ? item.offerPriceSnapshot
        : item.basePriceSnapshot ?? null
    const oldComputedUnitPrice =
      oldEffectivePrice == null
        ? null
        : isWeightMode
          ? Math.round(oldEffectivePrice * ((Number(item.weightGrams) || 0) / 1000) * 100) / 100
          : oldEffectivePrice
    const wasManuallyOverridden =
      oldComputedUnitPrice != null && Math.abs((Number(item.unitPrice) || 0) - oldComputedUnitPrice) > 0.009

    if (wasManuallyOverridden) {
      const snapshotUnchanged =
        nextBase === (item.basePriceSnapshot ?? null) && nextOffer === (item.offerPriceSnapshot ?? null)
      if (snapshotUnchanged) return item
      writes.push({
        id: item.id,
        basePriceSnapshot: nextBase,
        offerPriceSnapshot: nextOffer,
        unitPrice: Number(item.unitPrice) || 0,
        lineTotal: Number(item.lineTotal) || 0,
      })
      return { ...item, basePriceSnapshot: nextBase, offerPriceSnapshot: nextOffer }
    }

    const unchanged =
      nextBase === (item.basePriceSnapshot ?? null) &&
      nextOffer === (item.offerPriceSnapshot ?? null) &&
      nextUnitPrice === (Number(item.unitPrice) || 0)
    if (unchanged) return item

    writes.push({ id: item.id, basePriceSnapshot: nextBase, offerPriceSnapshot: nextOffer, unitPrice: nextUnitPrice, lineTotal: nextLineTotal })
    return { ...item, basePriceSnapshot: nextBase, offerPriceSnapshot: nextOffer, unitPrice: nextUnitPrice, lineTotal: nextLineTotal }
  })

  // One small UPDATE per changed line — order_items rows per order number in
  // the single digits, never a bulk/catalogue-wide write.
  for (const w of writes) {
    await supabase
      .from('order_items')
      .update({
        basePriceSnapshot: w.basePriceSnapshot,
        offerPriceSnapshot: w.offerPriceSnapshot,
        unitPrice: w.unitPrice,
        lineTotal: w.lineTotal,
      })
      .eq('id', w.id)
  }

  return refreshed
}

/** Recompute subtotal/orderTotal/netTotal from a set of line totals plus the
 * order's existing deliveryFee/discountAmount/walletUsed. Does NOT
 * re-evaluate the discount code or touch wallet balances — those stay as
 * whatever the last explicit Save set them to; only the price-driven totals
 * move. discountAmount is re-capped against the new orderTotal in case a
 * price refresh brought the total below what a previously-applied voucher
 * assumed. `manualDiscountAmount` (B2B negotiated discount, optional,
 * defaults to 0 for existing callers) stacks on top of discountAmount and is
 * capped the same way. */
export function computeOrderTotals(
  lineTotals: Array<number | null | undefined>,
  deliveryFee: number,
  discountAmount: number,
  walletUsed: number,
  manualDiscountAmount: number = 0,
): { subtotal: number; orderTotal: number; netTotal: number } {
  const subtotal = lineTotals.reduce((sum: number, v) => sum + (Number(v) || 0), 0)
  const orderTotal = subtotal + (Number(deliveryFee) || 0)
  const cappedDiscount = Math.min(Number(discountAmount) || 0, orderTotal)
  const cappedManualDiscount = Math.min(Number(manualDiscountAmount) || 0, Math.max(0, orderTotal - cappedDiscount))
  const afterVoucher = Math.max(0, orderTotal - cappedDiscount - cappedManualDiscount)
  const netTotal = Math.max(0, afterVoucher - (Number(walletUsed) || 0))
  return { subtotal, orderTotal, netTotal }
}

/**
 * Validate + resolve a B2B negotiated/manual discount from raw request
 * input against the order's gross total. Server-side re-validation mirrors
 * the discount-code path — the client only supplies type/value/reason, the
 * actual EGP amount is always computed here so a tampered client payload
 * can't claim an arbitrary discount.
 *  - 'percent': value clamped to 0-100.
 *  - 'fixed': value clamped to 0-orderTotal.
 * Returns nulls/zeros when type is missing/invalid or value <= 0.
 */
export function resolveManualDiscount(
  orderTotal: number,
  rawType: unknown,
  rawValue: unknown,
  rawReason: unknown,
): { type: 'percent' | 'fixed' | null; value: number; amount: number; reason: string | null } {
  const type = rawType === 'percent' || rawType === 'fixed' ? rawType : null
  const value = Math.max(0, Number(rawValue) || 0)
  const reason = String(rawReason || '').trim() || null
  if (!type || value <= 0) {
    return { type: null, value: 0, amount: 0, reason: null }
  }
  const clampedValue = type === 'percent' ? Math.min(value, 100) : Math.min(value, orderTotal)
  const amount = type === 'percent'
    ? Math.round(orderTotal * (clampedValue / 100) * 100) / 100
    : clampedValue
  return { type, value: clampedValue, amount: Math.min(amount, orderTotal), reason }
}

// Windowed orders fetch — applies the column allowlist + optional date filter.
// `fromDate` / `toDate` are YYYY-MM-DD strings compared against orders.orderDate.
// When both are undefined and `all=false`, caller is expected to apply its own
// window; this helper does no default windowing so it stays composable.
//
// Graceful fallback: if the DB is missing the optional `csAttachments` column
// (deployments that haven't run cs-attachments-migration.sql), the initial
// SELECT fails; we retry once with the column stripped so the endpoint
// keeps working in older environments.
export async function readOrdersWindow(opts: {
  fromDate?: string
  toDate?: string
  columns?: string
  limit?: number
  offset?: number
}): Promise<OrderRecord[]> {
  const cols = opts.columns || ORDER_COLUMNS
  const run = async (selectCols: string) => {
    let q = supabase
      .from('orders')
      .select(selectCols)
      .order('createdAt', { ascending: false })
    if (opts.fromDate) q = q.gte('orderDate', opts.fromDate)
    if (opts.toDate) q = q.lte('orderDate', opts.toDate)
    if (typeof opts.limit === 'number' && opts.limit > 0) {
      const start = Math.max(0, opts.offset || 0)
      q = q.range(start, start + opts.limit - 1)
    }
    return q
  }
  const { data, error } = await run(cols)
  if (!error) return (data || []) as unknown as OrderRecord[]

  // Retry without csAttachments if that's the only missing column — matches
  // the fallback pattern used by the orders POST/PUT handlers.
  const msg = String(error.message || '')
  if (/csAttachments|column .* does not exist/i.test(msg) && cols.includes('csAttachments')) {
    const fallbackCols = cols
      .split(',')
      .filter((c) => c.trim() !== 'csAttachments')
      .join(',')
    const retry = await run(fallbackCols)
    if (!retry.error) return (retry.data || []) as unknown as OrderRecord[]
    console.error('Error reading orders window (retry):', retry.error)
    return []
  }
  console.error('Error reading orders window:', error)
  return []
}

export async function readCustomers(): Promise<CustomerRecord[]> {
  return fetchAllRows<CustomerRecord>('customers')
}

export async function writeCustomers(_data: CustomerRecord[]): Promise<void> {
  // No-op: writes handled directly in API routes
}

// ─── Addresses ────────────────────────────────────────────────────────────────

export async function readAddresses(): Promise<CustomerAddressRecord[]> {
  return fetchAllRows<CustomerAddressRecord>('customer_addresses')
}

export async function writeAddresses(_data: CustomerAddressRecord[]): Promise<void> {
  // No-op: writes handled directly in API routes
}

// ─── Orders ───────────────────────────────────────────────────────────────────

export async function readOrders(): Promise<OrderRecord[]> {
  return fetchAllRows<OrderRecord>('orders', { column: 'createdAt', ascending: false })
}

export async function writeOrders(_data: OrderRecord[]): Promise<void> {
  // No-op: writes handled directly in API routes
}

// ─── Order Items ──────────────────────────────────────────────────────────────

export async function readOrderItems(): Promise<OrderItemRecord[]> {
  return fetchAllRows<OrderItemRecord>('order_items')
}

export async function writeOrderItems(_data: OrderItemRecord[]): Promise<void> {
  // No-op: writes handled directly in API routes
}

// ─── Order Delivery ───────────────────────────────────────────────────────────

export async function readOrderDelivery(): Promise<OrderDeliveryRecord[]> {
  return fetchAllRows<OrderDeliveryRecord>('order_delivery')
}

export async function writeOrderDelivery(_data: OrderDeliveryRecord[]): Promise<void> {
  // No-op: writes handled directly in API routes
}

// ─── Order Feedback ──────────────────────────────────────────────────────────
// One row per order (enforced by unique constraint on orderId). Captures
// the customer's post-delivery satisfaction rating + free-text comment as
// collected by a CS agent. Editable for 30 days; auto-creates a complaint
// when rating <= 2 OR when any of the detailed dimensions hits its
// negative bucket (see FEEDBACK_DIMENSIONS in lib/feedbackDimensions.ts).
export interface OrderFeedbackRecord {
  id: string
  orderId: string
  customerId: string | null
  rating: number // 1..5 (overall, required)
  comment: string
  collectedBy: string
  collectedAt: string
  contactChannel: 'phone' | 'whatsapp' | 'in-person' | 'other' | null
  followUpRequired: boolean
  escalatedComplaintId: string | null
  // ─── Detailed dimensions (all optional) ──────────────────────────────────
  productQuality: string | null         // جودة عالية جداً | جودة عالية | جودة منخفضة | جودة منخفضة جداً
  packaging: string | null              // ممتاز | جيد جداً | جيد | غير مقبول | أخرى
  packagingOther: string | null         // free text when packaging === 'أخرى'
  deliveryTimeliness: string | null     // مبكراً | في الوقت المحدد | متأخر | متأخر جداً
  customerService: string | null        // ممتاز | جيد جداً | جيد | ضعيف | أخرى
  customerServiceOther: string | null   // free text when customerService === 'أخرى'
  pricingValue: string | null           // ممتاز | جيد جداً | جيد | ضعيف
  appUsability: string | null           // سهل الاستخدام | ليس سهلاً ولا صعباً | صعب الاستخدام
  recommendToFriends: string | null     // نعم | لا
  createdAt: string
  updatedAt: string
}

export async function readOrderFeedback(): Promise<OrderFeedbackRecord[]> {
  return fetchAllRows<OrderFeedbackRecord>('order_feedback', {
    column: 'collectedAt',
    ascending: false,
  })
}

// ─── Edit History ─────────────────────────────────────────────────────────────

export async function readEditHistory(): Promise<EditHistoryRecord[]> {
  const { data, error } = await supabase
    .from('edit_history')
    .select('*')
    .range(0, 99999)
  if (error) {
    console.error('Error reading edit history:', error)
    return []
  }
  return data || []
}

export async function writeEditHistory(_data: EditHistoryRecord[]): Promise<void> {
  // No-op: writes handled directly in API routes
}

export async function appendEditHistory(record: Omit<EditHistoryRecord, 'id' | 'changedAt'>): Promise<void> {
  const newRecord = {
    id: generateId('hist'),
    changedAt: new Date().toISOString(),
    ...record,
  }
  const { error } = await supabase.from('edit_history').insert([newRecord])
  if (error) {
    console.error('Error appending edit history:', error)
  }
}

// ─── Tasks ────────────────────────────────────────────────────────────────────

export async function readTasks(): Promise<TaskRecord[]> {
  const { data, error } = await supabase.from('tasks').select('*')
  if (error) {
    console.error('Error reading tasks:', error)
    return []
  }
  return data || []
}

export async function writeTasks(_data: TaskRecord[]): Promise<void> {
  // No-op: writes handled directly in API routes
}

export async function createTask(task: Omit<TaskRecord, 'id' | 'createdAt' | 'updatedAt'>): Promise<TaskRecord> {
  const newTask: TaskRecord = {
    ...task,
    id: generateId('task'),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
  const { error } = await supabase.from('tasks').insert([newTask])
  if (error) {
    console.error('Error creating task:', error)
  }
  return newTask
}

export async function updateTask(id: string, updates: Partial<Omit<TaskRecord, 'id' | 'createdAt'>>): Promise<TaskRecord | null> {
  const updated = {
    ...updates,
    updatedAt: new Date().toISOString(),
  }
  const { data, error } = await supabase
    .from('tasks')
    .update(updated)
    .eq('id', id)
    .select()
    .single()

  if (error) {
    console.error('Error updating task:', error)
    return null
  }
  return data || null
}

export async function deleteTask(id: string): Promise<void> {
  const { error } = await supabase.from('tasks').delete().eq('id', id)
  if (error) {
    console.error('Error deleting task:', error)
  }
}

// ─── Delivery Zones ───────────────────────────────────────────────────────────

export async function readDeliveryZones(): Promise<DeliveryZoneRecord[]> {
  // Returns every row (zone, area, subArea). No longer forces 8 fixed zones.
  const { data, error } = await supabase
    .from('delivery_zones')
    .select('*')
    .order('zone', { ascending: true })
    .order('averageDistanceKm', { ascending: true })
    .range(0, 99999)
  if (error) {
    console.error('Error reading delivery zones:', error)
    return defaultDeliveryZones()
  }

  if (!data || data.length === 0) {
    return defaultDeliveryZones()
  }

  return (data as DeliveryZoneRecord[]).map((r) => ({
    ...r,
    zone: Number(r.zone) || 0,
    area: String(r.area || '').trim(),
    subArea: String((r as any).subArea || '').trim(),
    averageDistanceKm: Number(r.averageDistanceKm) || 0,
    deliveryCost: Number(r.deliveryCost) || 0,
    customerDeliveryFee: Number(r.customerDeliveryFee) || 0,
    freeDeliveryValue: Number(r.freeDeliveryValue) || 0,
  }))
}

export async function writeDeliveryZones(_data: DeliveryZoneRecord[]): Promise<void> {
  // No-op: writes handled directly in API routes
}

// Match a delivery zone by area + (optional) subArea. Used by every API route
// that computes delivery fee — single source of truth so the fee always lines
// up with what the admin sees in the Delivery Zones table.
//   - Exact (area + subArea) match wins.
//   - If no subArea given (or no exact row), fall back to the first row for the
//     area (so old orders without subArea still resolve to a fee).
//   - If area itself isn't found, fall back to the legacy default
//     (subtotal > 1800 ? 0 : 95) for backwards compatibility.
export async function computeDeliveryFee(
  subtotal: number,
  area?: string,
  subArea?: string
): Promise<number> {
  const a = String(area || '').trim()
  const sa = String(subArea || '').trim()

  const zones = await readDeliveryZones()
  const areaMatches = zones.filter((z) => String(z.area || '').trim() === a)
  if (areaMatches.length === 0) {
    return subtotal > 1800 ? 0 : 95
  }

  const matchedZone =
    (sa && areaMatches.find((z) => String(z.subArea || '').trim() === sa)) ||
    areaMatches[0]

  const freeThreshold = Number(matchedZone.freeDeliveryValue) || 0
  const customerFee = Number(matchedZone.customerDeliveryFee) || 0
  if (freeThreshold > 0 && subtotal >= freeThreshold) return 0
  return customerFee
}

// ─── Adahi Orders ─────────────────────────────────────────────────────────────

export async function readAdahiOrders(): Promise<AdahiOrderRecord[]> {
  const { data, error } = await supabase.from('adahi_orders').select('*')
  if (error) {
    console.error('Error reading adahi orders:', error)
    return []
  }
  return data || []
}

export async function writeAdahiOrders(_data: AdahiOrderRecord[]): Promise<void> {
  // No-op: writes handled directly in API routes
}

// ─── Products ─────────────────────────────────────────────────────────────────

export async function readProducts(): Promise<ProductRecord[]> {
  const { data, error } = await supabase.from('products').select('*')
  if (error) {
    console.error('Error reading products:', error)
    return []
  }
  return data || []
}

export async function writeProducts(_data: ProductRecord[]): Promise<void> {
  // No-op: writes handled directly in API routes
}

// ─── Order Settings ───────────────────────────────────────────────────────────

// Egress: this singleton row is read on nearly every page load and by the
// notifications bundle on every navigation, but only ever changes when an
// admin edits a settings screen. Cached via Next's `unstable_cache` (backed
// by Vercel's shared Data Cache, which survives cold starts — a plain
// in-process cache does NOT, since this app's low/sporadic traffic means
// nearly every request can land on a fresh serverless instance). The
// settings API route calls `revalidateTag` immediately on write (see
// order-settings/route.ts) so admin edits are never stale for long.
export const ORDER_SETTINGS_CACHE_TAG = 'order-settings'

const readOrderSettingsCached = unstable_cache(
  () => readOrderSettingsUncached(),
  ['order-settings-singleton'],
  { revalidate: 60, tags: [ORDER_SETTINGS_CACHE_TAG] }
)

export async function readOrderSettings(): Promise<OrderSettingsRecord> {
  return readOrderSettingsCached()
}

async function readOrderSettingsUncached(): Promise<OrderSettingsRecord> {
  const { data, error } = await supabase
    .from('order_settings')
    .select('*')
    .eq('id', 'singleton')
    .single()

  if (error || !data) {
    console.warn('Error reading order settings, using defaults:', error)
    return defaultOrderSettings()
  }

  try {
    const parsed = data as Partial<OrderSettingsRecord>
    const defaults = defaultOrderSettings()

    const normalized: OrderSettingsRecord = {
      orderReceivers: normalizeLookupRows(parsed.orderReceivers),
      orderMethods: normalizeLookupRows(parsed.orderMethods),
      customerSources: normalizeLookupRows(parsed.customerSources),
      orderTypes: normalizeLookupRows(parsed.orderTypes),
      paymentMethods: normalizeLookupRows(parsed.paymentMethods),
      orderStatuses: normalizeLookupRows(parsed.orderStatuses),
      complaintChannels: normalizeLookupRows(parsed.complaintChannels),
      complaintReasons: normalizeLookupRowsWithSubReasons((parsed as any).complaintReasons),
      complaintOwners: normalizeLookupRows((parsed as any).complaintOwners),
      complaintClosureActions: normalizeLookupRows((parsed as any).complaintClosureActions),
      monthlyCompensationBudget: Number(parsed.monthlyCompensationBudget) || 5000,
      monthlyTargetedUnitsGoal: Math.max(
        0,
        Number(
          (parsed as any).monthlyTargetedUnitsGoal ??
            (parsed as any).retention?.monthlyTargetedUnitsGoal ??
            (parsed as any).agentNotice?.monthlyTargetedUnitsGoal,
        ) || 0,
      ),
      slaHours: Math.max(1, Number(parsed.slaHours) || 4),
      agentNotice: {
        message: String((parsed.agentNotice as any)?.message || '').trim(),
        type: (['info', 'promo', 'warning', 'success'].includes((parsed.agentNotice as any)?.type)
          ? (parsed.agentNotice as any).type
          : 'info') as AgentNoticeRecord['type'],
        isActive: Boolean((parsed.agentNotice as any)?.isActive),
        updatedAt: (parsed.agentNotice as any)?.updatedAt || new Date().toISOString(),
      },
      retention: (parsed as any).retention || DEFAULT_RETENTION_CONFIG,
      autoActivateThreshold: Math.max(1, Number((parsed as any).autoActivateThreshold) || 3),
      autoActivateEnabled: (parsed as any).autoActivateEnabled !== false,
      megaOrderThreshold: Math.max(1, Number((parsed as any).megaOrderThreshold) || 3000),
      catalogues:
        Array.isArray((parsed as any).catalogues) && (parsed as any).catalogues.length > 0
          ? (parsed as any).catalogues
          : DEFAULT_CATALOGUES,
      customerIntelligence: (parsed as any).customerIntelligence || DEFAULT_CUSTOMER_INTELLIGENCE_CONFIG,
    }

    if (normalized.orderReceivers.length === 0) normalized.orderReceivers = defaults.orderReceivers
    if (normalized.orderMethods.length === 0) normalized.orderMethods = defaults.orderMethods
    if (normalized.customerSources.length === 0) normalized.customerSources = defaults.customerSources
    if (normalized.orderTypes.length === 0) normalized.orderTypes = defaults.orderTypes
    if (normalized.paymentMethods.length === 0) normalized.paymentMethods = defaults.paymentMethods
    if (normalized.orderStatuses.length === 0) normalized.orderStatuses = defaults.orderStatuses
    if (normalized.complaintChannels.length === 0) normalized.complaintChannels = defaults.complaintChannels
    if (normalized.complaintReasons.length === 0) normalized.complaintReasons = defaults.complaintReasons
    if (normalized.complaintOwners.length === 0) normalized.complaintOwners = defaults.complaintOwners
    if (normalized.complaintClosureActions.length === 0) normalized.complaintClosureActions = defaults.complaintClosureActions

    return normalized
  } catch (err) {
    console.error('Error normalizing order settings:', err)
    return defaultOrderSettings()
  }
}

export async function writeOrderSettings(_data: OrderSettingsRecord): Promise<void> {
  // No-op: writes handled directly in API routes
}

// ─── Daily Briefings ──────────────────────────────────────────────────────────

export async function readDailyBriefings(): Promise<DailyBriefingRecord[]> {
  const { data, error } = await supabase.from('daily_briefings').select('*')
  if (error) {
    console.error('Error reading daily briefings:', error)
    return []
  }

  return (data || []).map((briefing) => ({
    ...briefing,
    priority: (['low', 'medium', 'high'].includes(briefing.priority)
      ? briefing.priority
      : 'medium') as DailyBriefingRecord['priority'],
    isCompleted: Boolean(briefing.isCompleted),
  }))
}

export async function writeDailyBriefings(_data: DailyBriefingRecord[]): Promise<void> {
  // No-op: writes handled directly in API routes
}

export async function createDailyBriefing(
  briefing: Omit<DailyBriefingRecord, 'id' | 'createdAt' | 'updatedAt'>
): Promise<DailyBriefingRecord> {
  const newBriefing: DailyBriefingRecord = {
    ...briefing,
    id: generateId('brief'),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
  const { error } = await supabase.from('daily_briefings').insert([newBriefing])
  if (error) {
    console.error('Error creating daily briefing:', error)
  }
  return newBriefing
}

export async function updateDailyBriefing(
  id: string,
  updates: Partial<Omit<DailyBriefingRecord, 'id' | 'createdAt'>>
): Promise<DailyBriefingRecord | null> {
  const updated = { ...updates, updatedAt: new Date().toISOString() }
  const { data, error } = await supabase
    .from('daily_briefings')
    .update(updated)
    .eq('id', id)
    .select()
    .single()

  if (error) {
    console.error('Error updating daily briefing:', error)
    return null
  }
  return data || null
}

export async function deleteDailyBriefing(id: string): Promise<void> {
  const { error } = await supabase.from('daily_briefings').delete().eq('id', id)
  if (error) {
    console.error('Error deleting daily briefing:', error)
  }
}

// ─── Complaints ───────────────────────────────────────────────────────────────

async function generateTicketNumber(): Promise<string> {
  const now = new Date()
  const dateKey = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`
  const { data: complaints } = await supabase
    .from('complaints')
    .select('ticketNumber')
    .like('ticketNumber', `${dateKey}%`)
  const countForMonth = (complaints || []).length
  return `${dateKey}-${String(countForMonth + 1).padStart(4, '0')}`
}

export async function readComplaints(): Promise<ComplaintRecord[]> {
  const { data, error } = await supabase.from('complaints').select('*')
  if (error) {
    console.error('Error reading complaints:', error)
    return []
  }
  return data || []
}

export async function writeComplaints(_data: ComplaintRecord[]): Promise<void> {
  // No-op: writes handled directly in API routes
}

export async function createComplaint(
  complaint: Omit<ComplaintRecord, 'id' | 'ticketNumber' | 'createdAt' | 'updatedAt' | 'comments'>
): Promise<ComplaintRecord> {
  const ticketNumber = await generateTicketNumber()
  const newComplaint: ComplaintRecord = {
    ...complaint,
    id: generateId('comp'),
    ticketNumber,
    comments: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
  let { error } = await supabase.from('complaints').insert([newComplaint])
  // If the DB hasn't had one of the optional-column migrations applied yet
  // (subReason, complaintOwner, closureAction, attachments), the INSERT fails
  // because that column doesn't exist. Fall back to an INSERT that drops all
  // of them so complaint creation keeps working until the admin runs the
  // migration. Matches the csAttachments pattern.
  if (error && /subReason|complaintOwner|closureAction|attachments|column .* does not exist|PGRST204/i.test(error.message || '')) {
    const { subReason: _drop, complaintOwner: _drop2, closureAction: _drop3, attachments: _drop4, ...withoutOptional } = newComplaint as any
    void _drop
    void _drop2
    void _drop3
    void _drop4
    const retry = await supabase.from('complaints').insert([withoutOptional])
    error = retry.error
  }
  if (error) {
    console.error('Error creating complaint:', error)
  }
  return newComplaint
}

export async function updateComplaint(
  id: string,
  updates: Partial<Omit<ComplaintRecord, 'id' | 'ticketNumber' | 'createdAt'>>
): Promise<ComplaintRecord | null> {
  const updated = { ...updates, updatedAt: new Date().toISOString() }
  // Select COMPLAINT_COLUMNS explicitly (not '*') so a normal field edit
  // (status/subject/etc.) never echoes the attachments blob back to the
  // client — that column is only ever read via the dedicated lazy endpoint.
  let { data, error } = (await supabase
    .from('complaints')
    .update(updated)
    .eq('id', id)
    .select(COMPLAINT_COLUMNS)
    .single()) as { data: ComplaintRecord | null; error: any }

  // Same DB-migration fallback as createComplaint — retry without the
  // optional columns if they aren't there yet.
  if (error && /subReason|complaintOwner|closureAction|attachments|column .* does not exist|PGRST204/i.test(error.message || '')) {
    const { subReason: _drop, complaintOwner: _drop2, closureAction: _drop3, attachments: _drop4, ...withoutOptional } = updated as any
    void _drop
    void _drop2
    void _drop3
    void _drop4
    const retry = (await supabase
      .from('complaints')
      .update(withoutOptional)
      .eq('id', id)
      .select(COMPLAINT_COLUMNS)
      .single()) as { data: ComplaintRecord | null; error: any }
    data = retry.data
    error = retry.error
  }

  if (error) {
    console.error('Error updating complaint:', error)
    return null
  }
  return data || null
}

export async function addComplaintComment(
  complaintId: string,
  authorName: string,
  text: string
): Promise<ComplaintRecord | null> {
  // Read-modify-write on the comments array — the caller (/api/complaints)
  // has `revalidate = 60` with no `dynamic`, which would otherwise let this
  // SELECT serve a cached (pre-existing-comments) snapshot. Two comments
  // added within the same cache window would silently drop the earlier one.
  noStore()
  const comment: ComplaintCommentRecord = {
    id: generateId('comment'),
    authorName,
    text,
    createdAt: new Date().toISOString(),
  }

  const { data: existing, error: fetchError } = await supabase
    .from('complaints')
    .select('comments')
    .eq('id', complaintId)
    .single()

  if (fetchError) {
    console.error('Error fetching complaint for comment:', fetchError)
    return null
  }

  const updatedComments = [...((existing?.comments as ComplaintCommentRecord[]) || []), comment]
  const { data, error } = (await supabase
    .from('complaints')
    .update({ comments: updatedComments, updatedAt: new Date().toISOString() })
    .eq('id', complaintId)
    .select(COMPLAINT_COLUMNS)
    .single()) as { data: ComplaintRecord | null; error: any }

  if (error) {
    console.error('Error adding complaint comment:', error)
    return null
  }
  return data || null
}

export async function deleteComplaint(id: string): Promise<void> {
  const { error } = await supabase.from('complaints').delete().eq('id', id)
  if (error) {
    console.error('Error deleting complaint:', error)
  }
}

// ─── Loyalty helpers ──────────────────────────────────────────────────────────

export const DEFAULT_LOYALTY_CONFIG: LoyaltyConfig = {
  mode: 'orders',
  tiers: [
    { name: 'Bronze', threshold: 0, icon: '🥉', color: '#cd7f32' },
    { name: 'Silver', threshold: 5, icon: '🥈', color: '#a8a9ad' },
    { name: 'Gold', threshold: 10, icon: '🥇', color: '#ffd700' },
    { name: 'Platinum', threshold: 20, icon: '💎', color: '#e5e4e2' },
  ],
}

export function resolveCustomerTier(
  loyalty: LoyaltyConfig,
  stats: { completedOrderCount: number; totalRevenue: number }
): LoyaltyTierConfig {
  const value = loyalty.mode === 'revenue' ? stats.totalRevenue : stats.completedOrderCount
  const sorted = [...loyalty.tiers].sort((a, b) => b.threshold - a.threshold)
  const match = sorted.find((t) => value >= t.threshold)
  return match || sorted[sorted.length - 1] || { name: 'Bronze', threshold: 0, icon: '🥉', color: '#cd7f32' }
}

// ─── Discount Codes ───────────────────────────────────────────────────────────

export interface DiscountCodeRecord {
  id: string
  code: string
  type: 'percent' | 'value'
  amount: number
  maxDiscount: number | null
  minOrderTotal: number | null
  isActive: boolean
  expiresAt: string | null
  usageLimit: number | null
  usedCount: number
  createdAt: string
  updatedAt: string
}

// Egress: small table, but was being re-read in full on every discount-codes
// admin page load. Cached via `unstable_cache` (shared Data Cache, survives
// cold starts); invalidated immediately on create/update (see
// api/discount-codes routes) so edits are never stale.
export const DISCOUNT_CODES_CACHE_TAG = 'discount-codes'

const readDiscountCodesCached = unstable_cache(
  () => readDiscountCodesUncached(),
  ['discount-codes-all'],
  { revalidate: 60, tags: [DISCOUNT_CODES_CACHE_TAG] }
)

export async function readDiscountCodes(): Promise<DiscountCodeRecord[]> {
  return readDiscountCodesCached()
}

async function readDiscountCodesUncached(): Promise<DiscountCodeRecord[]> {
  const { data, error } = await supabase.from('discount_codes').select('*')
  if (error) {
    console.error('Error reading discount codes:', error)
    return []
  }
  return data || []
}

export async function writeDiscountCodes(_data: DiscountCodeRecord[]): Promise<void> {
  // No-op: writes handled directly in API routes
}

export async function evaluateDiscountCode(
  code: string,
  grossTotal: number
): Promise<{ ok: boolean; reason?: string; discount: number; code?: DiscountCodeRecord }> {
  if (!code) return { ok: false, reason: 'الكود مطلوب', discount: 0 }

  const { data } = await supabase
    .from('discount_codes')
    .select('*')
    .ilike('code', code)
    .limit(1)

  const match = (data || [])[0] as DiscountCodeRecord | undefined
  if (!match) return { ok: false, reason: 'الكود غير موجود', discount: 0 }
  if (!match.isActive) return { ok: false, reason: 'الكود غير نشط', discount: 0 }
  if (match.expiresAt && new Date(match.expiresAt) < new Date())
    return { ok: false, reason: 'الكود منتهي الصلاحية', discount: 0 }
  if (match.usageLimit != null && match.usedCount >= match.usageLimit)
    return { ok: false, reason: 'تم الوصول للحد الأقصى من الاستخدام', discount: 0 }
  if (match.minOrderTotal != null && grossTotal < match.minOrderTotal)
    return { ok: false, reason: `الحد الأدنى للطلب ${match.minOrderTotal} جنيه`, discount: 0 }

  let discount =
    match.type === 'percent' ? (grossTotal * match.amount) / 100 : match.amount
  if (match.maxDiscount != null) discount = Math.min(discount, match.maxDiscount)
  discount = Math.min(discount, grossTotal)

  return { ok: true, discount: parseFloat(discount.toFixed(2)), code: match }
}
