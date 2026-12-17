'use client'

import { Fragment, useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import toast from 'react-hot-toast'
import { useAuthStore } from '@/lib/auth'
import { cairoDateString, cairoTimeString, formatCairoFriendly } from '@/lib/cairoTime'
import { compressImage } from '@/lib/imageCompression'
import { useDiscountCodeInfo } from '@/lib/discountCodeInfo'
import { liveVoucherDiscount } from '@/lib/voucherAmount'
import { lineRatePerKg, effectivePricePerKg } from '@/lib/b2bLineRate'
import {
  CatalogueEntry,
  CataloguePrice,
  DEFAULT_CATALOGUES,
  resolveCatalogueKey,
  catalogueBasePrice,
  catalogueOfferPrice,
  catalogueStockStatus,
  catalogueStockQuantity,
  isAvailableInCatalogue,
} from '@/lib/catalogue'
import WhatsAppShare from './WhatsAppShare'
import ImageLightbox from './ImageLightbox'
import AskInChatButton from './AskInChatButton'

type Product = {
  id: string
  productName: string
  productDescription?: string
  productCategory?: string
  packagingType?: string
  weightGrams: number
  basePrice: number
  offerPrice: number | null
  productCondition: 'فريش' | 'مبردة' | 'مجمد'
  isActive: boolean
  isTargeted?: boolean
  stockStatus?: 'available' | 'low' | 'out'
  stockQuantity?: number | null
  /** 'weight' = sold per kg; basePrice/offerPrice are interpreted as price-per-kg. */
  pricingMode?: 'unit' | 'weight'
  /** Explicit membership in the 'online' catalogue — defaults to true. */
  onlineEnabled?: boolean
  /** Non-'online' catalogue prices, embedded by GET /api/products. */
  prices?: Record<string, CataloguePrice>
}

type CustomerAddress = {
  id: string
  addressLabel: string
  area?: string
  subArea?: string
  streetAddress: string
  googleMapsLink: string
}

type DeliveryZone = {
  zone: number
  area: string
  subArea?: string
  customerDeliveryFee: number
  freeDeliveryValue: number
}

type OrderItemForm = {
  productId: string
  productNameInput: string
  quantity: number
  weightGrams: number
  unitPrice: number
  specialInstructions: string
  /** CS-entered quantity snapshot, set by branch on first amend. */
  originalQuantity?: number | null
  /** CS-entered weight (grams) snapshot, set by branch on first amend. */
  originalWeightGrams?: number | null
  /**
   * Frozen product base price at order placement (per-piece for unit mode,
   * per-kg for weight mode). null on pre-migration rows.
   */
  basePriceSnapshot?: number | null
  /** Frozen offer price at order placement. null when no offer was active. */
  offerPriceSnapshot?: number | null
  /**
   * True for a one-off custom line with no catalog product behind it
   * (free-text name typed by CS instead of picking from the catalogue).
   * When true, `productNameInput` IS the custom item's name and `unitPrice`
   * is fully free-entry.
   */
  isCustomItem?: boolean
  /**
   * Optional CS quick-adjust percentage applied on top of the catalogue
   * price (e.g. +10 for a 10% surcharge). Purely an audit-trail record —
   * `unitPrice` already reflects the adjusted price.
   */
  priceAdjustmentPct?: number | null
  /** Required-in-UI free-text reason when priceAdjustmentPct is set. */
  priceAdjustmentReason?: string | null
  /**
   * B2B weight lines only: this line's own agreed price per kg (its saved
   * unit price ÷ its weight, or what the agent typed). Used when the weight
   * changes so a negotiated price is never replaced by the catalogue price.
   * Client-only — never sent to the server.
   */
  ratePerKg?: number | null
  /**
   * True once the agent deliberately changed this line's price (typed it,
   * refreshed prices). Sent to the server so it can tell a real price change
   * from an accidental drop; cleared after a successful save.
   */
  priceEdited?: boolean
}

const normalizeProductName = (value: string) =>
  String(value || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()

const findProductByName = (products: Product[], productNameInput: string) => {
  const normalizedInput = normalizeProductName(productNameInput)
  if (!normalizedInput) return null

  // Strict equality only — fuzzy substring matching caused the field to keep
  // snapping back to the previously selected product when typing a new name.
  return products.find((p) => normalizeProductName(p.productName) === normalizedInput) || null
}

type OrderFormModel = {
  orderDate: string
  orderTime: string
  orderType: string
  orderReceiver: string
  orderMethod: string
  phone: string
  customerName: string
  customerType: 'جديد' | 'قديم' | 'عائد' | 'استكمال' | 'استرجاع' | 'استبدال' | 'تسويق' | 'تعويض' | 'فحص' | 'تحصيل'
  customerSource: string
  deliveryAddressId: string
  addressLabel: string
  deliveryArea: string
  deliverySubArea: string
  streetAddress: string
  googleMapsLink: string
  paymentMethod: string
  orderStatus: string
  cancellationReason: 'نفاد المنتج' | 'عدم توفر' | 'تأخير التوصيل' | 'سعر مرتفع' | 'موعد غير مناسب' | 'Other' | ''
  notes: string
  followUp: boolean
  followUpNotes: string
  scheduledDate: string
  scheduledTimeSlot: '' | 'صباحي' | 'مسائي' | 'ساعة محددة'
  scheduledSpecificTime: string
  csAttachments: CSAttachmentForm[]
}

// CS-side attachment captured on the order form. We use a separate form
// type (vs. lib/omsData's CSAttachment) so the form state stays a pure
// React-friendly value and the persistence shape can evolve independently.
type CSAttachmentForm = {
  id: string
  url: string        // data URL (base64)
  caption: string
  uploadedBy: string
  uploadedAt: string
}

type DeliveryData = {
  deliveryStatus: 'لم يخرج بعد' | 'جاهز' | 'في الطريق' | 'تم التوصيل'
  branchComments: string
  productPhotos: string[]
  invoicePhoto: string
  deliveredAt: string | null
}

const ORDER_TYPES_FALLBACK = ['B2B', 'Online', 'Instashop', 'App']
const ORDER_RECEIVERS_FALLBACK = ['رنا', 'مى', 'ميرنا', 'أمل']
const ORDER_METHODS_FALLBACK = ['FB', 'Call', 'App', 'WhatsApp', 'B2B', 'W.S']
const CUSTOMER_TYPES: OrderFormModel['customerType'][] = ['جديد', 'قديم', 'عائد', 'استكمال', 'استرجاع', 'استبدال', 'تسويق', 'تعويض', 'فحص', 'تحصيل']
const CUSTOMER_SOURCES_FALLBACK = ['Facebook', 'Instashop', 'Google', 'Breadfast', 'Friend', 'Branch', 'Family', 'Instagram', 'Play Store', 'Ad', 'GoodsMart', 'Other']
// 'مؤجل' removed going forward — historical orders already set to it still
// display fine via the FieldSelect fallback (options={orderStatuses.includes(...) ? ... : [form.orderStatus, ...]}).
const ORDER_STATUSES_FALLBACK = ['تم', 'لاغي', 'حجز']
const CANCELLATION_REASONS: string[] = ['نفاد المنتج', 'عدم توفر', 'تأخير التوصيل', 'سعر مرتفع', 'موعد غير مناسب', 'Other']
const PAYMENT_METHODS_FALLBACK = ['Instapay', 'Cash', 'Visa', 'Credit']

function getDefaultOrderModel(): OrderFormModel {
  // Always use Cairo wall-clock so an order placed just after midnight is
  // tagged with the new Cairo day (even if the server/browser is in UTC).
  const orderDate = cairoDateString()
  const orderTime = cairoTimeString()

  return {
    orderDate,
    orderTime,
    orderType: 'Online',
    orderReceiver: 'رنا',
    orderMethod: 'Call',
    phone: '',
    customerName: '',
    customerType: 'جديد',
    customerSource: 'Facebook',
    deliveryAddressId: '__new',
    addressLabel: 'Home',
    deliveryArea: '',
    deliverySubArea: '',
    streetAddress: '',
    googleMapsLink: '',
    paymentMethod: 'Cash',
    orderStatus: 'تم',
    cancellationReason: '',
    notes: '',
    followUp: false,
    followUpNotes: '',
    scheduledDate: '',
    scheduledTimeSlot: '',
    scheduledSpecificTime: '',
    csAttachments: [],
  }
}

const emptyItem = (): OrderItemForm => ({
  productId: '',
  productNameInput: '',
  quantity: 1,
  weightGrams: 0,
  unitPrice: 0,
  specialInstructions: '',
  originalQuantity: null,
  originalWeightGrams: null,
  basePriceSnapshot: null,
  offerPriceSnapshot: null,
  isCustomItem: false,
  priceAdjustmentPct: null,
  priceAdjustmentReason: '',
  ratePerKg: null,
  priceEdited: false,
})

/**
 * Decimal kg input that keeps its own draft string so the user can type
 * "1.", "1.2", "0.5" naturally without the value being clipped by Number()
 * round-tripping on every keystroke.
 *
 * UX guardrails (to avoid grams/kg confusion):
 * - Placeholder shows an example in kg (e.g. "1.5").
 * - A live "= NNN جم" hint appears below so the user always sees the gram equivalent.
 * - If the value looks like grams entered by mistake (≥ 10 kg, e.g. "1150"),
 *   a one-click warning lets the user convert it (÷ 1000).
 */
function WeightKgInput({
  grams,
  pricePerKg,
  onChange,
}: {
  grams: number
  pricePerKg: number
  onChange: (next: { weightGrams: number; unitPrice: number }) => void
}) {
  const [draft, setDraft] = useState<string>(grams ? (grams / 1000).toString() : '')

  // Sync from outside (e.g. product change) only when the numeric value
  // diverges — so typing "1." (grams=1000) doesn't get clobbered back to "1".
  useEffect(() => {
    const expected = grams ? grams / 1000 : 0
    const draftNum = Number(draft)
    if (Number.isNaN(draftNum) || draftNum !== expected) {
      setDraft(grams ? (grams / 1000).toString() : '')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grams])

  const kgNum = Number(draft) || 0
  const gramsPreview = Math.round(kgNum * 1000)
  // Likely-grams-by-mistake when the user types an integer >= 10 (kg)
  const looksLikeGrams = kgNum >= 10 && /^\d+$/.test(draft.trim())

  const applyDivideByThousand = () => {
    const correctedKg = kgNum / 1000
    const nextGrams = Math.round(correctedKg * 1000)
    const nextUnitPrice = Math.round(pricePerKg * correctedKg * 100) / 100
    setDraft(String(correctedKg))
    onChange({ weightGrams: nextGrams, unitPrice: nextUnitPrice })
  }

  return (
    <div className="flex flex-col gap-1">
      <input
        type="text"
        inputMode="decimal"
        value={draft}
        onChange={(e) => {
          const raw = e.target.value
          // Allow empty, digits, and a single decimal point (Western or Arabic).
          const normalized = raw.replace(/٫/g, '.')
          if (normalized !== '' && !/^\d*\.?\d*$/.test(normalized)) return
          setDraft(normalized)
          const kg = Number(normalized) || 0
          const nextGrams = Math.round(kg * 1000)
          const nextUnitPrice = Math.round(pricePerKg * kg * 100) / 100
          onChange({ weightGrams: nextGrams, unitPrice: nextUnitPrice })
        }}
        onFocus={(e) => e.currentTarget.select()}
        className={`w-24 px-2 py-1 border rounded text-left ${looksLikeGrams ? 'border-red-400 bg-red-50' : ''}`}
        dir="ltr"
        placeholder="1.5"
        title="أدخل الوزن بالكيلوجرام (مثال: 1.5 لـ 1500 جم)"
      />
      {kgNum > 0 && (
        <span className="text-[10px] text-gray-500 ltr text-left" dir="ltr">
          = {gramsPreview.toLocaleString()} جم
        </span>
      )}
      {looksLikeGrams && (
        <button
          type="button"
          onClick={applyDivideByThousand}
          className="text-[10px] font-bold text-red-700 bg-red-50 border border-red-300 rounded px-1.5 py-0.5 hover:bg-red-100 text-right leading-tight"
          title={`القيمة بالكيلو وليس بالجرام — هل قصدت ${(kgNum / 1000).toString()} كج؟`}
        >
          ⚠️ {kgNum} كج؟ اضغط لتحويلها إلى {(kgNum / 1000).toString()} كج
        </button>
      )}
    </div>
  )
}

type Props = {
  mode: 'create' | 'edit'
  orderId?: string
}

export default function OrderForm({ mode, orderId }: Props) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { user } = useAuthStore()

  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [isLookupLoading, setIsLookupLoading] = useState(false)
  const [customerStatus, setCustomerStatus] = useState<{ status: 'active' | 'warning' | 'suspended'; reason: string | null } | null>(null)
  // Wallet credit captured at customer-lookup time. `customerWalletBalance`
  // is the latest balance pulled from the CRM (null before lookup, 0 if the
  // customer has none, > 0 if they have credit to spend). `walletUsedInput`
  // is the raw string the agent typed so we don't fight with controlled
  // input formatting. `loadedCustomerId` is the customer FK we matched on
  // — used by the API to credit/debit the right wallet on save.
  const [loadedCustomerId, setLoadedCustomerId] = useState<string | null>(null)
  const [customerWalletBalance, setCustomerWalletBalance] = useState<number | null>(null)
  // For an edit, this is the walletUsed amount that was already deducted
  // from the customer's balance on the previous save — we surface it as
  // "available again" inside the cap so editing doesn't double-count.
  const [previousWalletUsed, setPreviousWalletUsed] = useState<number>(0)
  const [walletUsedInput, setWalletUsedInput] = useState<string>('')
  const [discountCodeInput, setDiscountCodeInput] = useState('')
  const [appliedDiscount, setAppliedDiscount] = useState<{ code: string; amount: number; type: 'percent' | 'value'; value: number } | null>(null)
  // B2B negotiated/manual discount — a separate, parallel path alongside the
  // promo/voucher discount above. Only shown/sent when orderType === 'B2B'.
  const [manualDiscountType, setManualDiscountType] = useState<'' | 'percent' | 'fixed'>('')
  const [manualDiscountValueInput, setManualDiscountValueInput] = useState('')
  const [manualDiscountReason, setManualDiscountReason] = useState('')
  const [isCheckingDiscount, setIsCheckingDiscount] = useState(false)
  // Full-screen image preview (reuses already-loaded src — no extra egress).
  const [lightbox, setLightbox] = useState<{ src: string; alt?: string } | null>(null)
  // Definitions of all discount codes (code -> percent/value rule), used to show
  // the *brief* of an applied code (e.g. "خصم 10%") even after a saved order is
  // reopened — the order row itself only stores the flat EGP amount.
  const discountCodeInfo = useDiscountCodeInfo()

  const [products, setProducts] = useState<Product[]>([])
  const [catalogues, setCatalogues] = useState<CatalogueEntry[]>(DEFAULT_CATALOGUES)
  const [addresses, setAddresses] = useState<CustomerAddress[]>([])
  const [deliveryZones, setDeliveryZones] = useState<DeliveryZone[]>([])
  const [orderReceivers, setOrderReceivers] = useState<string[]>(ORDER_RECEIVERS_FALLBACK)
  const [orderMethods, setOrderMethods] = useState<string[]>(ORDER_METHODS_FALLBACK)
  const [customerSources, setCustomerSources] = useState<string[]>(CUSTOMER_SOURCES_FALLBACK)
  const [orderTypes, setOrderTypes] = useState<string[]>(ORDER_TYPES_FALLBACK)
  const [paymentMethods, setPaymentMethods] = useState<string[]>(PAYMENT_METHODS_FALLBACK)
  const [orderStatuses, setOrderStatuses] = useState<string[]>(ORDER_STATUSES_FALLBACK)
  const [form, setForm] = useState<OrderFormModel>(getDefaultOrderModel())
  const [items, setItems] = useState<OrderItemForm[]>([emptyItem()])
  const [isRefreshingPrices, setIsRefreshingPrices] = useState(false)
  const [deliveryData, setDeliveryData] = useState<DeliveryData | null>(null)
  const [loadedOrderInfo, setLoadedOrderInfo] = useState<{ appOrderNo: string } | null>(null)

  // Phase 2H — lazy-load state for photos + CS attachments. On edit, the
  // initial GET returns empty arrays plus counts; we hydrate the real bytes
  // only when the user clicks a "عرض" button, or automatically before
  // add/remove so new items append instead of overwriting. `photosLoaded`
  // also gates the save payload: when false, we omit `csAttachments` so
  // the server keeps whatever is already in the DB (see the PUT handler's
  // `Array.isArray(body.csAttachments) ? body.csAttachments : existing`).
  const [photosLoaded, setPhotosLoaded] = useState(mode === 'create')
  const [isLoadingPhotos, setIsLoadingPhotos] = useState(false)
  const [savedCsCount, setSavedCsCount] = useState(0)
  const [savedProductPhotosCount, setSavedProductPhotosCount] = useState(0)
  const [savedHasInvoicePhoto, setSavedHasInvoicePhoto] = useState(false)

  const setDirtyFlag = (dirty: boolean) => {
    if (typeof window === 'undefined' || mode !== 'create') return
    window.sessionStorage.setItem('order-form-dirty', dirty ? 'true' : 'false')
  }

  useEffect(() => {
    const loadBase = async () => {
      try {
        const [productsRes, zonesRes, settingsRes, cataloguesRes] = await Promise.all([
          fetch('/api/products?columns=lite'),
          fetch('/api/delivery-zones'),
          fetch('/api/order-settings'),
          fetch('/api/catalogues'),
        ])

        const productsData = await productsRes.json()
        const activeProducts = (productsData.products || []).filter((p: Product) => p.isActive)
        setProducts(activeProducts)

        if (cataloguesRes.ok) {
          const cataloguesData = await cataloguesRes.json().catch(() => null)
          const list = Array.isArray(cataloguesData?.catalogues) ? cataloguesData.catalogues : []
          setCatalogues(list.length > 0 ? list : DEFAULT_CATALOGUES)
        }

        // Diagnostic: count stock states so we can confirm low/out actually arrive in the client.
        if (typeof window !== 'undefined') {
          const lowList = activeProducts.filter((p: any) => String(p?.stockStatus || '').toLowerCase().trim() === 'low')
          const outList = activeProducts.filter((p: any) => String(p?.stockStatus || '').toLowerCase().trim() === 'out')
          // eslint-disable-next-line no-console
          console.info('[OrderForm] products loaded', {
            total: activeProducts.length,
            low: lowList.length,
            out: outList.length,
            lowSample: lowList.slice(0, 3).map((p: any) => ({ name: p.productName, stockStatus: p.stockStatus, stockQuantity: p.stockQuantity })),
          })
        }

        const zonesData = await zonesRes.json()
        const zones = Array.isArray(zonesData.zones) ? zonesData.zones : []
        setDeliveryZones(zones)

        if (settingsRes.ok) {
          const settingsData = await settingsRes.json()
          const receivers = Array.isArray(settingsData.options?.orderReceivers)
            ? settingsData.options.orderReceivers
            : ORDER_RECEIVERS_FALLBACK
          const methods = Array.isArray(settingsData.options?.orderMethods)
            ? settingsData.options.orderMethods
            : ORDER_METHODS_FALLBACK
          const sources = Array.isArray(settingsData.options?.customerSources)
            ? settingsData.options.customerSources
            : CUSTOMER_SOURCES_FALLBACK

          setOrderReceivers(receivers.length > 0 ? receivers : ORDER_RECEIVERS_FALLBACK)
          setOrderMethods(methods.length > 0 ? methods : ORDER_METHODS_FALLBACK)
          setCustomerSources(sources.length > 0 ? sources : CUSTOMER_SOURCES_FALLBACK)

          const types = Array.isArray(settingsData.options?.orderTypes) ? settingsData.options.orderTypes : ORDER_TYPES_FALLBACK
          const payments = Array.isArray(settingsData.options?.paymentMethods) ? settingsData.options.paymentMethods : PAYMENT_METHODS_FALLBACK
          const statuses = Array.isArray(settingsData.options?.orderStatuses) ? settingsData.options.orderStatuses : ORDER_STATUSES_FALLBACK

          setOrderTypes(types.length > 0 ? types : ORDER_TYPES_FALLBACK)
          setPaymentMethods(payments.length > 0 ? payments : PAYMENT_METHODS_FALLBACK)
          setOrderStatuses(statuses.length > 0 ? statuses : ORDER_STATUSES_FALLBACK)

          if (mode === 'create') {
            // Admin-chosen defaults (Settings → "افتراضي") win; otherwise
            // the previous behaviour (built-in default / first active value).
            const d = settingsData.options?.defaults || {}
            const pick = (list: string[], def: unknown, prevVal: string, fallback: string) =>
              typeof def === 'string' && list.includes(def) ? def : list.includes(prevVal) ? prevVal : fallback
            setForm((prev) => ({
              ...prev,
              orderReceiver: pick(receivers, d.orderReceiver, prev.orderReceiver, receivers[0] || ORDER_RECEIVERS_FALLBACK[0]),
              orderMethod: pick(methods, d.orderMethod, prev.orderMethod, methods[0] || ORDER_METHODS_FALLBACK[1]),
              customerSource: pick(sources, d.customerSource, prev.customerSource, sources[0] || CUSTOMER_SOURCES_FALLBACK[0]),
              orderType: pick(types, d.orderType, prev.orderType, types[1] || ORDER_TYPES_FALLBACK[1]),
              paymentMethod: pick(payments, d.paymentMethod, prev.paymentMethod, payments[0] || PAYMENT_METHODS_FALLBACK[1]),
              orderStatus: pick(statuses, d.orderStatus, prev.orderStatus, statuses[0] || ORDER_STATUSES_FALLBACK[0]),
            }))
          }
        }

        if (mode === 'create' && zones.length > 0) {
          setForm((prev) => ({
            ...prev,
            deliveryArea: prev.deliveryArea || String(zones[0].area || ''),
          }))
        }

        if (mode === 'edit' && orderId) {
          const orderRes = await fetch(`/api/orders/${orderId}`, { cache: 'no-store' })
          if (!orderRes.ok) {
            console.error('[OrderForm] order fetch failed', orderRes.status, await orderRes.text().catch(() => ''))
            throw new Error('Failed to load order')
          }
          const orderData = await orderRes.json()
          const order = orderData.order || {}

          setForm({
            orderDate: order.orderDate || '',
            orderTime: order.orderTime || '',
            orderType: order.orderType || ORDER_TYPES_FALLBACK[1],
            orderReceiver: order.orderReceiver || '',
            orderMethod: order.orderMethod || '',
            phone: order.customer?.phone || '',
            customerName: order.customer?.customerName || '',
            customerType: order.customerType || 'جديد',
            customerSource: order.customerSource || CUSTOMER_SOURCES_FALLBACK[0],
            deliveryAddressId: order.address?.id || '__new',
            addressLabel: order.address?.addressLabel || 'Home',
            deliveryArea: order.address?.area || '',
            deliverySubArea: order.address?.subArea || '',
            streetAddress: order.address?.streetAddress || '',
            googleMapsLink: order.address?.googleMapsLink || '',
            paymentMethod: order.paymentMethod || PAYMENT_METHODS_FALLBACK[1],
            orderStatus: order.orderStatus || ORDER_STATUSES_FALLBACK[0],
            cancellationReason: order.cancellationReason || '',
            notes: order.notes || '',
            followUp: Boolean(order.followUp),
            followUpNotes: order.followUpNotes || '',
            scheduledDate: order.scheduledDate || '',
            scheduledTimeSlot: (order.scheduledTimeSlot as OrderFormModel['scheduledTimeSlot']) || '',
            scheduledSpecificTime: order.scheduledSpecificTime || '',
            // Phase 2H — never seed csAttachments from the light GET; that
            // response no longer includes the base64 bytes. The state stays
            // empty until the user clicks "عرض المرفقات" (see
            // ensurePhotosLoaded below).
            csAttachments: Array.isArray(order.csAttachments) ? order.csAttachments : [],
          })

          // Phase 2H — capture the server-provided metadata so the UI can
          // render "N مرفقات محفوظة — اضغط للعرض" without paying egress.
          setPhotosLoaded(Boolean(order.photosLoaded))
          setSavedCsCount(Number(order.csAttachmentsCount) || 0)
          setSavedProductPhotosCount(Number(order.productPhotosCount) || 0)
          setSavedHasInvoicePhoto(Boolean(order.hasInvoicePhoto))

          // Best-effort: load other addresses for this customer (non-fatal).
          if (order.customer?.phone) {
            try {
              const lookupRes = await fetch(`/api/customers?phone=${encodeURIComponent(order.customer.phone)}`)
              if (lookupRes.ok) {
                const lookupData = await lookupRes.json()
                setAddresses(Array.isArray(lookupData.addresses) ? lookupData.addresses : [])
                // Capture wallet balance + customer id so the wallet UI is
                // populated when the agent reopens an existing order.
                if (lookupData?.customer) {
                  setLoadedCustomerId(String(lookupData.customer.id))
                  setCustomerWalletBalance(Number(lookupData.customer.wallet) || 0)
                }
              } else {
                setAddresses([])
              }
            } catch (err) {
              console.warn('[OrderForm] customer addresses lookup failed', err)
              setAddresses([])
            }
          } else {
            setAddresses([])
          }

          const mappedItems = (Array.isArray(order.items) ? order.items : []).map((item: any) => ({
            productId: item.productId,
            productNameInput: item.productName || '',
            quantity: item.quantity,
            weightGrams: item.weightGrams,
            unitPrice: item.unitPrice,
            specialInstructions: item.specialInstructions || '',
            originalQuantity: item.originalQuantity ?? null,
            originalWeightGrams: item.originalWeightGrams ?? null,
            basePriceSnapshot: item.basePriceSnapshot ?? null,
            offerPriceSnapshot: item.offerPriceSnapshot ?? null,
            isCustomItem: item.isCustomItem ?? false,
            priceAdjustmentPct: item.priceAdjustmentPct ?? null,
            priceAdjustmentReason: item.priceAdjustmentReason || '',
            // B2B lines remember their own agreed price per kg (see ratePerKg).
            ratePerKg: order.orderType === 'B2B' ? lineRatePerKg(item.unitPrice, item.weightGrams) : null,
            priceEdited: false,
          }))

          setItems(mappedItems.length > 0 ? mappedItems : [emptyItem()])

          setLoadedOrderInfo({ appOrderNo: order.appOrderNo || '' })

          // Restore the voucher that CS applied at save time so it survives
          // close/reopen and is visible to whoever edits the order next.
          if (order.discountCode && Number(order.discountAmount) > 0) {
            setAppliedDiscount({
              code: String(order.discountCode),
              amount: Number(order.discountAmount) || 0,
              // We don't persist the original 'percent vs value' flag, so we
              // display the saved discount as a flat EGP amount which is
              // accurate regardless of the original rule.
              type: 'value',
              value: Number(order.discountAmount) || 0,
            })
            setDiscountCodeInput(String(order.discountCode))
          } else {
            setAppliedDiscount(null)
            setDiscountCodeInput('')
          }

          // Restore the negotiated/manual (B2B) discount, if any.
          if (order.manualDiscountType && Number(order.manualDiscountAmount) > 0) {
            setManualDiscountType(order.manualDiscountType)
            setManualDiscountValueInput(String(order.manualDiscountValue ?? ''))
            setManualDiscountReason(order.manualDiscountReason || '')
          } else {
            setManualDiscountType('')
            setManualDiscountValueInput('')
            setManualDiscountReason('')
          }

          // Restore previously-applied wallet usage (if any) so editing
          // the order shows the same amount in the wallet input.
          const savedWalletUsed = Number((order as any).walletUsed) || 0
          setPreviousWalletUsed(savedWalletUsed)
          setWalletUsedInput(savedWalletUsed > 0 ? String(savedWalletUsed) : '')

          // Load delivery data if available
          if (order.delivery) {
            setDeliveryData(order.delivery)
          }
        }
      } catch (err) {
        console.error('[OrderForm] loadBase failed', err)
        toast.error('خطأ في تحميل بيانات النموذج')
      } finally {
        setIsLoading(false)
      }
    }

    loadBase()
  }, [mode, orderId])

  // Keep the in-memory product prices/stock from going stale on a
  // long-open "New Order" tab. `products`/`catalogueProducts` above are
  // otherwise only ever fetched once on mount, so if an admin changes a
  // price while a CS agent's tab has been open for a while, every item
  // added from that point on would silently use the old price (the order
  // is submitted with whatever `unitPrice` the client computed — see the
  // 2026-08 "290 instead of 285" bug). The visibility/focus listeners do
  // the real work here (refetch the instant an agent alt-tabs back or
  // restores a minimized window — exactly the moment staleness would
  // otherwise bite). The interval is just a safety net for a tab that
  // stays continuously visible/focused for hours without ever blurring;
  // prices only change ~once/day in practice, so this is kept long
  // (60 min) to avoid adding needless Supabase egress across every open
  // order-form tab.
  useEffect(() => {
    let cancelled = false
    const refreshProducts = async () => {
      try {
        const res = await fetch('/api/products?columns=lite')
        if (!res.ok || cancelled) return
        const data = await res.json()
        const activeProducts = (data.products || []).filter((p: Product) => p.isActive)
        if (!cancelled) setProducts(activeProducts)
      } catch (err) {
        console.warn('[OrderForm] periodic product refresh failed', err)
      }
    }

    const intervalId = window.setInterval(refreshProducts, 60 * 60 * 1000)
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') refreshProducts()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refreshProducts)

    return () => {
      cancelled = true
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refreshProducts)
    }
  }, [])

  // Prefill from URL when launching new order from a customer profile.
  // Supports ?phone=...&name=...&customerId=...
  useEffect(() => {
    if (mode !== 'create' || isLoading) return
    const phoneParam = (searchParams.get('phone') || '').trim()
    const nameParam = (searchParams.get('name') || '').trim()
    if (!phoneParam && !nameParam) return

    let cancelled = false
    const run = async () => {
      try {
        setIsLookupLoading(true)
        const qs = new URLSearchParams()
        if (phoneParam) qs.set('phone', phoneParam)
        if (nameParam) qs.set('name', nameParam)
        const res = await fetch(`/api/customers?${qs.toString()}`)
        const data = await res.json()
        if (cancelled) return

        if (!data?.customer) {
          // No match — just seed the phone/name so the agent sees the prefill.
          setForm((prev) => ({
            ...prev,
            phone: phoneParam || prev.phone,
            customerName: nameParam || prev.customerName,
            customerType: 'جديد',
          }))
          toast('عميل جديد — لم يتم العثور على بيانات سابقة')
          return
        }

        setAddresses(Array.isArray(data.addresses) ? data.addresses : [])
        const firstAddress = data.addresses?.[0]
        const lookedUpStatus = (data.customer?.status as 'active' | 'warning' | 'suspended') || 'active'
        setCustomerStatus({ status: lookedUpStatus, reason: data.customer?.statusReason || null })
        // Capture identity + wallet so the status banner and wallet badge both
        // render — same behaviour as the manual lookup path.
        setLoadedCustomerId(String(data.customer.id))
        setCustomerWalletBalance(Number(data.customer.wallet) || 0)

        setForm((prev) => ({
          ...prev,
          phone: data.customer.phone || phoneParam || prev.phone,
          customerName: data.customer.customerName || nameParam || prev.customerName,
          customerType: 'قديم',
          deliveryAddressId: firstAddress?.id || '__new',
          addressLabel: firstAddress?.addressLabel || 'Home',
          deliveryArea: firstAddress?.area || '',
          deliverySubArea: firstAddress?.subArea || '',
          streetAddress: firstAddress?.streetAddress || '',
          googleMapsLink: firstAddress?.googleMapsLink || '',
        }))
        toast.success('تم تعبئة بيانات العميل')
      } catch (err) {
        console.warn('[OrderForm] prefill from URL failed', err)
      } finally {
        if (!cancelled) setIsLookupLoading(false)
      }
    }
    run()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, isLoading])

  // Reorder: /orders/new?reorderFrom=<orderId> opens a NEW (unsaved) order
  // pre-filled from the previous order so CS can review/edit then save.
  // Copies customer, address, order type/method/receiver/source, payment,
  // notes, line items (with their previous prices) and any B2B negotiated
  // discount. Does NOT copy: date/time (today), status (default), schedule,
  // attachments, voucher code, wallet usage, follow-up.
  useEffect(() => {
    if (mode !== 'create' || isLoading) return
    const sourceId = (searchParams.get('reorderFrom') || '').trim()
    if (!sourceId) return

    let cancelled = false
    const run = async () => {
      try {
        setIsLookupLoading(true)
        const res = await fetch(`/api/orders/${encodeURIComponent(sourceId)}`, { cache: 'no-store' })
        if (!res.ok) throw new Error('Failed to load source order')
        const data = await res.json()
        const src = data?.order
        if (cancelled || !src) return

        setForm((prev) => ({
          ...prev,
          orderType: src.orderType || prev.orderType,
          orderReceiver: src.orderReceiver || prev.orderReceiver,
          orderMethod: src.orderMethod || prev.orderMethod,
          customerSource: src.customerSource || prev.customerSource,
          phone: src.customer?.phone || '',
          customerName: src.customer?.customerName || '',
          customerType: 'قديم',
          deliveryAddressId: src.address?.id || '__new',
          addressLabel: src.address?.addressLabel || 'Home',
          deliveryArea: src.address?.area || '',
          deliverySubArea: src.address?.subArea || '',
          streetAddress: src.address?.streetAddress || '',
          googleMapsLink: src.address?.googleMapsLink || '',
          paymentMethod: src.paymentMethod || prev.paymentMethod,
          notes: src.notes || '',
        }))

        const mapped = (Array.isArray(src.items) ? src.items : []).map((item: any) => ({
          ...emptyItem(),
          productId: item.isCustomItem ? '' : item.productId || '',
          productNameInput: item.productName || '',
          quantity: item.quantity,
          weightGrams: item.weightGrams,
          unitPrice: item.unitPrice,
          specialInstructions: item.specialInstructions || '',
          basePriceSnapshot: item.basePriceSnapshot ?? null,
          offerPriceSnapshot: item.offerPriceSnapshot ?? null,
          isCustomItem: item.isCustomItem ?? false,
          priceAdjustmentPct: item.priceAdjustmentPct ?? null,
          priceAdjustmentReason: item.priceAdjustmentReason || '',
          // A B2B reorder keeps the previous agreed price per kg.
          ratePerKg: src.orderType === 'B2B' ? lineRatePerKg(item.unitPrice, item.weightGrams) : null,
        }))
        setItems(mapped.length > 0 ? mapped : [emptyItem()])

        if (src.orderType === 'B2B' && src.manualDiscountType && Number(src.manualDiscountAmount) > 0) {
          setManualDiscountType(src.manualDiscountType)
          setManualDiscountValueInput(String(src.manualDiscountValue ?? ''))
          setManualDiscountReason(src.manualDiscountReason || '')
        }

        // Same customer lookup the manual "بحث" does: addresses list,
        // status banner and current wallet balance.
        const phone = String(src.customer?.phone || '').trim()
        if (phone) {
          const lookupRes = await fetch(`/api/customers?phone=${encodeURIComponent(phone)}`)
          const lookup = lookupRes.ok ? await lookupRes.json() : null
          if (!cancelled && lookup?.customer) {
            setAddresses(Array.isArray(lookup.addresses) ? lookup.addresses : [])
            const st = (lookup.customer.status as 'active' | 'warning' | 'suspended') || 'active'
            setCustomerStatus({ status: st, reason: lookup.customer.statusReason || null })
            setLoadedCustomerId(String(lookup.customer.id))
            setCustomerWalletBalance(Number(lookup.customer.wallet) || 0)
          }
        }

        setDirtyFlag(true)
        toast.success(`🔄 تم نسخ بيانات الطلب ${src.appOrderNo || ''} — راجع ثم احفظ`)
      } catch (err) {
        console.warn('[OrderForm] reorder prefill failed', err)
        toast.error('تعذر تحميل بيانات الطلب السابق')
      } finally {
        if (!cancelled) setIsLookupLoading(false)
      }
    }
    run()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, isLoading])

  useEffect(() => {
    setDirtyFlag(false)
    return () => setDirtyFlag(false)
  }, [mode])

  const subtotal = useMemo(
    () => items.reduce((sum, item) => sum + (Number(item.quantity) || 0) * (Number(item.unitPrice) || 0), 0),
    [items]
  )

  // Which price list applies to this order, resolved from its order type
  // (Online/App -> 'online', Instashop -> 'instashop', B2B -> 'b2b', or any
  // admin-configured mapping). Every price/stock-affecting lookup below
  // reads from `catalogueProducts` (basePrice/offerPrice/stockStatus/
  // stockQuantity already resolved for this catalogue) instead of the raw
  // `products` list, so switching order type re-prices the whole form with
  // zero extra network requests.
  const catalogueKey = useMemo(
    () => resolveCatalogueKey(form.orderType, catalogues),
    [form.orderType, catalogues]
  )
  const catalogueProducts = useMemo(
    () =>
      products
        .filter((p) => isAvailableInCatalogue(p, catalogueKey))
        .map((p) => ({
          ...p,
          basePrice: catalogueBasePrice(p, catalogueKey) ?? 0,
          offerPrice: catalogueOfferPrice(p, catalogueKey),
          stockStatus: catalogueStockStatus(p, catalogueKey),
          stockQuantity: catalogueStockQuantity(p, catalogueKey),
        })),
    [products, catalogueKey]
  )
  const selectedZone = useMemo(() => {
    const area = String(form.deliveryArea || '').trim()
    const sub = String(form.deliverySubArea || '').trim()
    const matches = deliveryZones.filter((z) => String(z.area || '').trim() === area)
    if (matches.length === 0) return null
    return (sub && matches.find((z) => String(z.subArea || '').trim() === sub)) || matches[0]
  }, [deliveryZones, form.deliveryArea, form.deliverySubArea])

  // Sub-areas available under the currently selected area
  const subAreaOptions = useMemo(() => {
    const area = String(form.deliveryArea || '').trim()
    if (!area) return [] as string[]
    return Array.from(
      new Set(
        deliveryZones
          .filter((z) => String(z.area || '').trim() === area)
          .map((z) => String(z.subArea || '').trim())
          .filter(Boolean)
      )
    )
  }, [deliveryZones, form.deliveryArea])
  const freeDeliveryValue = Number(selectedZone?.freeDeliveryValue || 0)
  const baseCustomerDeliveryFee = Number(selectedZone?.customerDeliveryFee || 0)
  const deliveryFee = selectedZone
    ? freeDeliveryValue > 0 && subtotal >= freeDeliveryValue
      ? 0
      : baseCustomerDeliveryFee
    : subtotal > 1800
    ? 0
    : 95
  const orderTotal = subtotal + deliveryFee

  // Voucher / discount-code applied to the gross total. Follows the live
  // basket (see voucherAmount.ts) instead of the amount stored at the last save.
  const voucherAmount = appliedDiscount
    ? liveVoucherDiscount(discountCodeInfo[appliedDiscount.code.toUpperCase()], orderTotal, appliedDiscount.amount)
    : 0
  const discountAmount = appliedDiscount ? Math.min(voucherAmount, orderTotal) : 0
  // B2B negotiated/manual discount — stacks on top of the voucher discount
  // above. Mirrors the server's resolveManualDiscount() so the on-screen
  // preview matches what will actually be persisted.
  const manualDiscountBase = Math.max(0, orderTotal - discountAmount)
  const manualDiscountValueRaw = Math.max(0, Number(manualDiscountValueInput) || 0)
  const manualDiscountAmount = !manualDiscountType || manualDiscountValueRaw <= 0
    ? 0
    : manualDiscountType === 'percent'
      ? Math.min(Math.round(manualDiscountBase * (Math.min(manualDiscountValueRaw, 100) / 100) * 100) / 100, manualDiscountBase)
      : Math.min(manualDiscountValueRaw, manualDiscountBase)
  // Wallet credit applied on top of the voucher. We cap the wallet
  // application to (a) what the customer actually has + whatever was
  // already debited on this order in edit mode — so editing a saved order
  // doesn't artificially shrink the cap — and (b) what's still owed after
  // the voucher is taken off, so the customer is never charged below 0.
  const afterVoucher = Math.max(0, orderTotal - discountAmount - manualDiscountAmount)
  const walletAvailable = Math.max(0, (customerWalletBalance ?? 0) + previousWalletUsed)
  const walletUsedRaw = Number(walletUsedInput) || 0
  const walletUsed = Math.max(0, Math.min(walletUsedRaw, walletAvailable, afterVoucher))
  const netTotal = Math.max(0, afterVoucher - walletUsed)
  const walletBalanceAfter = Math.max(0, walletAvailable - walletUsed)

  const handleApplyDiscount = async () => {
    const code = discountCodeInput.trim().toUpperCase()
    if (!code) {
      toast.error('أدخل كود الخصم')
      return
    }
    setIsCheckingDiscount(true)
    try {
      const res = await fetch(`/api/discount-codes/validate?code=${encodeURIComponent(code)}&gross=${orderTotal}`, { cache: 'no-store' })
      const data = await res.json()
      if (!data.ok) {
        setAppliedDiscount(null)
        toast.error(data.reason || 'الكود غير صالح')
        return
      }
      setAppliedDiscount({ code: data.code, amount: Number(data.discount) || 0, type: data.type, value: Number(data.amount) || 0 })
      toast.success(`✅ تم تطبيق خصم ${(Number(data.discount) || 0).toLocaleString()} ج.م`)
    } catch {
      toast.error('تعذر التحقق من الكود')
    } finally {
      setIsCheckingDiscount(false)
    }
  }

  const handleClearDiscount = () => {
    setAppliedDiscount(null)
    setDiscountCodeInput('')
  }

  // CS-side attachments (proof of payment, ID copy, financial transaction
  // receipts, etc.). We store images as base64 data URLs — same approach
  // used for branch productPhotos / invoicePhoto — and persist them as a
  // JSONB column on the order row. Each file is converted client-side
  // before save so the PUT/POST payload is the only network round-trip.
  //
  // Phase 2H — images are downscaled + re-encoded to JPEG q=0.72 client-side
  // (see @/lib/imageCompression). Typical result: 4 MB camera photo → ~250 KB
  // on save, and 15-20× smaller egress on every subsequent read. Non-image
  // files (PDFs) pass through unchanged.
  const MAX_CS_ATTACHMENT_BYTES = 5 * 1024 * 1024 // 5 MB per file

  // Manual "تحديث الأسعار" button — حجز orders only. Forces the same
  // catalogue-aware price-snapshot refresh the server also runs
  // automatically once scheduledDate arrives, so an agent/admin can check
  // current prices early (or right after a catalogue price change) without
  // waiting. Updates local item state in place so the price cells re-render
  // immediately with the new snapshot.
  const handleRefreshPrices = async () => {
    if (!orderId) return
    setIsRefreshingPrices(true)
    try {
      const res = await fetch(`/api/orders/${orderId}/refresh-prices`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data?.error || 'فشل تحديث الأسعار')
        return
      }
      const refreshedByProductId = new Map<
        string,
        { basePriceSnapshot: number | null; offerPriceSnapshot: number | null; unitPrice: number | null }
      >(
        (Array.isArray(data.items) ? data.items : []).map((i: any) => [
          i.productId,
          {
            basePriceSnapshot: i.basePriceSnapshot ?? null,
            offerPriceSnapshot: i.offerPriceSnapshot ?? null,
            unitPrice: i.unitPrice ?? null,
          },
        ]),
      )
      setItems((prev) =>
        prev.map((it) => {
          const fresh = refreshedByProductId.get(it.productId)
          if (!fresh) return it
          const nextUnit = fresh.unitPrice != null ? fresh.unitPrice : it.unitPrice
          const unitChanged = Number(nextUnit) !== Number(it.unitPrice)
          return {
            ...it,
            basePriceSnapshot: fresh.basePriceSnapshot,
            offerPriceSnapshot: fresh.offerPriceSnapshot,
            // The server recomputes unitPrice from the refreshed base/offer
            // (weight-aware) — apply it directly so subtotal/orderTotal/
            // netTotal (all derived live from items[].unitPrice) update
            // immediately, matching the newly-persisted order totals.
            unitPrice: nextUnit,
            // A price the refresh itself changed is a deliberate catalogue
            // refresh: keep it from being mistaken for an accidental drop,
            // and let later weight edits follow the refreshed rate.
            ...(unitChanged
              ? { priceEdited: true, ratePerKg: form.orderType === 'B2B' ? lineRatePerKg(nextUnit, it.weightGrams) : null }
              : {}),
          }
        }),
      )
      toast.success('تم تحديث الأسعار والإجمالي')
    } catch {
      toast.error('فشل تحديث الأسعار')
    } finally {
      setIsRefreshingPrices(false)
    }
  }

  // Phase 2H — pull the actual photo bytes on demand. The initial order GET
  // returns empty arrays + counts; this fetch hydrates them so the UI can
  // render thumbnails and so any subsequent add/remove operates on the full
  // saved set (rather than overwriting saved photos with a new-only array).
  const ensurePhotosLoaded = async (): Promise<CSAttachmentForm[] | null> => {
    if (photosLoaded) return form.csAttachments || []
    if (!orderId) {
      // create mode — no server photos to fetch.
      setPhotosLoaded(true)
      return form.csAttachments || []
    }
    if (savedCsCount === 0 && savedProductPhotosCount === 0 && !savedHasInvoicePhoto) {
      setPhotosLoaded(true)
      return form.csAttachments || []
    }
    setIsLoadingPhotos(true)
    try {
      const res = await fetch(`/api/orders/${orderId}/photos`, { cache: 'no-store' })
      if (!res.ok) throw new Error('Failed to load photos')
      const data = await res.json()
      const csList: CSAttachmentForm[] = Array.isArray(data.csAttachments) ? data.csAttachments : []
      setForm((prev) => ({ ...prev, csAttachments: csList }))
      setDeliveryData((prev) =>
        prev
          ? {
              ...prev,
              productPhotos: Array.isArray(data.productPhotos) ? data.productPhotos : [],
              invoicePhoto: (data.invoicePhoto as string) || '',
            }
          : prev,
      )
      setPhotosLoaded(true)
      // Return the freshly-loaded list so callers (e.g. saveAttachmentsOnly)
      // don't rely on the still-stale `form.csAttachments` from this render
      // closure — sending that empty array would wipe the saved attachments.
      return csList
    } catch {
      toast.error('تعذر تحميل الصور')
      return null
    } finally {
      setIsLoadingPhotos(false)
    }
  }

  // Phase 2H — accept File[] (not a live FileList). The caller snapshots the
  // list synchronously in onChange and then resets `input.value`; if we took
  // a FileList reference here, the `await` inside would let the reset run
  // first and empty the list, silently dropping the upload.
  const handleAddCsAttachments = async (files: File[]) => {
    if (!files || files.length === 0) return
    // Phase 2H — ensure any existing attachments are loaded first so we
    // append rather than overwrite.
    const ok = await ensurePhotosLoaded()
    if (ok === null) return
    const newOnes: CSAttachmentForm[] = []
    for (const file of files) {
      if (file.size > MAX_CS_ATTACHMENT_BYTES) {
        toast.error(`الملف "${file.name}" أكبر من 5MB — اختر صورة أصغر`)
        continue
      }
      try {
        const dataUrl = await compressImage(file)
        newOnes.push({
          id: `cs-att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          url: dataUrl,
          caption: '',
          uploadedBy: user?.name || user?.id || 'unknown',
          uploadedAt: new Date().toISOString(),
        })
      } catch (err) {
        console.warn('[OrderForm] failed to read CS attachment', err)
        toast.error(`تعذر قراءة الملف "${file.name}"`)
      }
    }
    if (newOnes.length === 0) return
    setDirtyFlag(true)
    setForm((prev) => ({ ...prev, csAttachments: [...(prev.csAttachments || []), ...newOnes] }))
  }

  const handleUpdateCsAttachmentCaption = (id: string, caption: string) => {
    setDirtyFlag(true)
    setForm((prev) => ({
      ...prev,
      csAttachments: (prev.csAttachments || []).map((a) =>
        a.id === id ? { ...a, caption } : a,
      ),
    }))
  }

  const handleRemoveCsAttachment = (id: string) => {
    setDirtyFlag(true)
    setForm((prev) => ({
      ...prev,
      csAttachments: (prev.csAttachments || []).filter((a) => a.id !== id),
    }))
  }

  const handleLookupCustomer = async () => {
    const cleanPhone = form.phone.trim()
    const cleanName = form.customerName.trim()
    if (!cleanPhone && !cleanName) {
      toast.error('أدخل رقم الهاتف أو اسم العميل أولاً')
      return
    }

    setIsLookupLoading(true)
    try {
      const params = new URLSearchParams()
      if (cleanPhone) params.set('phone', cleanPhone)
      if (cleanName) params.set('name', cleanName)

      const response = await fetch(`/api/customers?${params.toString()}`)
      const data = await response.json()

      if (!data.customer) {
        setAddresses([])
        setCustomerStatus(null)
        setLoadedCustomerId(null)
        setCustomerWalletBalance(null)
        setWalletUsedInput('')
        setForm((prev) => ({
          ...prev,
          customerName: '',
          customerType: 'جديد',
          deliveryAddressId: '__new',
          deliveryArea: '',
          deliverySubArea: '',
          streetAddress: '',
          googleMapsLink: '',
        }))
        toast('عميل جديد، يمكنك متابعة إدخال البيانات')
        return
      }

      setAddresses(data.addresses || [])
      const firstAddress = data.addresses?.[0]

      const lookedUpStatus = (data.customer?.status as 'active' | 'warning' | 'suspended') || 'active'
      setCustomerStatus({
        status: lookedUpStatus,
        reason: data.customer?.statusReason || null,
      })

      // Capture wallet credit so the form can offer it as a discount.
      setLoadedCustomerId(String(data.customer.id))
      setCustomerWalletBalance(Number(data.customer.wallet) || 0)
      // New lookup — reset any wallet-usage carried over from a previous
      // search on the same form session.
      setPreviousWalletUsed(0)
      setWalletUsedInput('')

      setForm((prev) => ({
        ...prev,
        phone: data.customer.phone || prev.phone,
        customerName: data.customer.customerName || '',
        customerType: 'قديم',
        deliveryAddressId: firstAddress?.id || '__new',
        addressLabel: firstAddress?.addressLabel || 'Home',
        deliveryArea: firstAddress?.area || '',
        deliverySubArea: firstAddress?.subArea || '',
        streetAddress: firstAddress?.streetAddress || '',
        googleMapsLink: firstAddress?.googleMapsLink || '',
      }))

      toast.success('تم العثور على بيانات العميل')
    } catch {
      toast.error('تعذر البحث عن العميل')
    } finally {
      setIsLookupLoading(false)
    }
  }

  const updateForm = <K extends keyof OrderFormModel>(key: K, value: OrderFormModel[K]) => {
    setDirtyFlag(true)
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  const updateItem = (index: number, patch: Partial<OrderItemForm>) => {
    setDirtyFlag(true)
    setItems((prev) => prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)))
  }

  // Shared by the optimistic (in-memory list) fill-in and the live
  // re-verification below — same B2B/weight-per-kg rules either way.
  const computeUnitPriceFields = (product: { basePrice?: number | null; offerPrice?: number | null; pricingMode?: string; weightGrams?: number }) => {
    const isWeight = product.pricingMode === 'weight'
    const isB2B = form.orderType === 'B2B'
    const pricePerUnit = isB2B
      ? Number(product.basePrice ?? 0)
      : Number(product.offerPrice ?? product.basePrice ?? 0)
    const estimatedGrams = Number(product.weightGrams) > 0 ? Number(product.weightGrams) : 1000
    const unitPrice = isWeight
      ? Math.round(pricePerUnit * (estimatedGrams / 1000) * 100) / 100
      : pricePerUnit
    return { unitPrice, weightGrams: isWeight ? estimatedGrams : Number(product.weightGrams) || 0 }
  }

  const onProductNameChange = (index: number, productName: string) => {
    setDirtyFlag(true)
    const selected = findProductByName(catalogueProducts, productName)

    if (!selected) {
      updateItem(index, { productNameInput: productName, productId: '', ratePerKg: null, priceEdited: false })
      return
    }

    // Optimistic fill from the in-memory (possibly stale) list — keeps the
    // UI instant. Corrected below by a live, no-store lookup.
    const optimistic = computeUnitPriceFields(selected)
    updateItem(index, {
      productNameInput: productName,
      productId: selected.id,
      weightGrams: optimistic.weightGrams,
      unitPrice: optimistic.unitPrice,
      // A different product starts from the catalogue price again.
      ratePerKg: null,
      priceEdited: false,
    })

    // Re-verify against the DB right now, bypassing both the in-memory list
    // and the `?columns=lite` edge cache (see 2026-08 "290 instead of 285"
    // bug — a price change while a "New Order" tab was open silently used
    // the stale price). Only correct the row if it's still the same product
    // (agent may have changed the selection again before this resolves).
    fetch(`/api/products?id=${encodeURIComponent(selected.id)}`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const fresh = data?.product
        if (!fresh) return
        const corrected = computeUnitPriceFields({
          basePrice: catalogueBasePrice(fresh, catalogueKey),
          offerPrice: catalogueOfferPrice(fresh, catalogueKey),
          pricingMode: fresh.pricingMode,
          weightGrams: fresh.weightGrams,
        })
        setItems((prev) =>
          prev.map((item, idx) =>
            idx === index && item.productId === selected.id ? { ...item, unitPrice: corrected.unitPrice, weightGrams: corrected.weightGrams } : item,
          ),
        )
      })
      .catch((err) => console.warn('[OrderForm] live price re-check failed', err))
  }

  const addItem = () => {
    setDirtyFlag(true)
    setItems((prev) => [...prev, emptyItem()])
  }
  const addCustomItem = () => {
    setDirtyFlag(true)
    setItems((prev) => [...prev, { ...emptyItem(), isCustomItem: true }])
  }
  const removeItem = (index: number) => {
    setDirtyFlag(true)
    setItems((prev) => {
      // If it's the last remaining row, reset it instead of removing —
      // so the agent can clear/start over the single line.
      if (prev.length <= 1) return [emptyItem()]
      return prev.filter((_, idx) => idx !== index)
    })
  }

  const handleAddressSelection = (addressId: string) => {
    setDirtyFlag(true)
    const selected = addresses.find((a) => a.id === addressId)
    if (!selected) {
      updateForm('deliveryAddressId', '__new')
      updateForm('deliveryArea', '')
      updateForm('deliverySubArea', '')
      updateForm('streetAddress', '')
      updateForm('googleMapsLink', '')
      updateForm('addressLabel', 'Home')
      return
    }

    setForm((prev) => ({
      ...prev,
      deliveryAddressId: selected.id,
      addressLabel: selected.addressLabel || 'Home',
      deliveryArea: selected.area || '',
      deliverySubArea: (selected as any).subArea || '',
      streetAddress: selected.streetAddress,
      googleMapsLink: selected.googleMapsLink || '',
    }))
  }

  // Narrow save path used when the order is locked (post-delivery): only
  // the csAttachments array is sent. All other order fields stay frozen on
  // the server. CS uses this to upload proof-of-payment / receipt photos
  // that arrive after the branch has marked the order as delivered.
  //
  // Phase 2H — this path only fires after the user has interacted with
  // attachments (upload/add flow calls ensurePhotosLoaded first), so
  // `form.csAttachments` here IS authoritative and safe to send.
  const saveAttachmentsOnly = async () => {
    if (!orderId) return
    // Attachments are only sent when they were loaded in this session (the
    // upload/remove flow always loads them first). If they were never
    // opened, nothing changed — skip them so a payment/notes-only save
    // doesn't download every attachment (egress) just to re-send it.
    const csToSave = photosLoaded ? form.csAttachments || [] : null
    setIsSaving(true)
    try {
      const response = await fetch(`/api/orders/${orderId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attachmentsOnly: true,
          ...(csToSave ? { csAttachments: csToSave } : {}),
          // General comments (ملاحظات) stay editable on a locked/delivered
          // order so CS can always record follow-ups, complaints context,
          // payment notes, etc. Payment method is also correctable.
          // Everything else on the order stays frozen.
          notes: form.notes || '',
          paymentMethod: form.paymentMethod || '',
          createdBy: user?.name || user?.id || 'unknown',
          role: user?.role || '',
        }),
      })
      if (!response.ok) {
        const err = await response.json().catch(() => ({}))
        toast.error(err?.error || 'حدث خطأ أثناء الحفظ')
        return
      }
      const data = await response.json()
      setDirtyFlag(false)
      if (data?.warning) {
        toast.error(data.warning, { duration: 8000 })
      } else {
        toast.success('✅ تم الحفظ')
      }
      // Phase 2H — do NOT router.refresh here. That would re-run the light
      // GET which returns `csAttachments: []` + a count and re-shows the
      // "N مرفقات محفوظة — اضغط للعرض" banner, hiding the thumbnails the
      // CS agent just uploaded. Update the saved-count instead so the
      // banner reflects reality on the next full visit.
      setSavedCsCount(Array.isArray(csToSave) ? csToSave.length : 0)
      setPhotosLoaded(true)
    } catch {
      toast.error('حدث خطأ أثناء الحفظ')
    } finally {
      setIsSaving(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    if (isLocked) {
      // Locked orders allow ONLY csAttachments updates — route to the
      // narrow attachments-only save path so CS can still upload receipts
      // / proof-of-payment after the branch has marked the order delivered.
      return saveAttachmentsOnly()
    }

    const resolvedDeliveryArea = form.deliveryArea.trim() || String(deliveryZones[0]?.area || '').trim()

    if (!form.phone.trim()) return toast.error('رقم الهاتف مطلوب')
    if (!form.customerName.trim()) return toast.error('اسم العميل مطلوب')
    if (!resolvedDeliveryArea) return toast.error('اختر المنطقة')
    if (!form.streetAddress.trim()) return toast.error('عنوان التوصيل مطلوب')

    const normalizedItems = items
      .map((i) => {
        if (i.isCustomItem) {
          return {
            ...i,
            productId: '',
            weightGrams: Number(i.weightGrams) || 0,
            unitPrice: Number(i.unitPrice) || 0,
          }
        }
        const productByName = findProductByName(catalogueProducts, i.productNameInput)

        return {
          ...i,
          productId: i.productId || productByName?.id || '',
          weightGrams: Number(i.weightGrams) || Number(productByName?.weightGrams) || 0,
          unitPrice: Number(i.unitPrice) || Number(productByName?.offerPrice ?? productByName?.basePrice ?? 0),
        }
      })
      .filter((i) => (i.isCustomItem ? i.productNameInput.trim() : i.productId) && i.quantity > 0 && i.productNameInput.trim())

    const validItems = normalizedItems
    if (validItems.length === 0) return toast.error('أضف منتجاً واحداً على الأقل')

    if (manualDiscountType && !manualDiscountReason.trim()) {
      return toast.error('أدخل سبب الخصم التفاوضي')
    }

    // Stock checks: surface as non-blocking warnings so CS can still place the
    // order (e.g. customer wants to wait for restock, or branch has stock not
    // yet reflected in the system). Admin/branch can review via the order
    // notes which products were out / over-quantity at the time of creation.
    const outOfStockNames = validItems
      .map((i) => {
        const p = products.find((pp) => pp.id === i.productId)
        if (!p) return null
        const s = String((p.stockStatus as any) || '').toLowerCase().trim()
        // Quantity is an OPTIONAL, informational-only field on the branch
        // stock page ("عدد القطع المتاحة (اختياري)") — it must never override
        // an explicit stockStatus. A branch marking a product "متاح" while
        // leaving quantity at 0/blank was being silently flipped back to
        // "غير متاح" here, which looked like a caching/sync glitch but was
        // actually this bad override.
        const isOut = s === 'out' || s === 'out_of_stock' || s === 'unavailable' || s === 'غير متاح'
        return isOut ? p.productName : null
      })
      .filter(Boolean) as string[]
    if (outOfStockNames.length > 0) {
      toast(`⚠️ تم إنشاء الطلب رغم أن المنتج غير متاح: ${outOfStockNames.join('، ')}`, {
        icon: '⛔',
        duration: 6000,
        style: { background: '#fef2f2', color: '#991b1b', border: '1px solid #fecaca' },
      })
    }

    // Same treatment for low-stock breaches — warn, don't block.
    const lowStockBreaches = validItems
      .map((i) => {
        const p = products.find((pp) => pp.id === i.productId)
        if (!p) return null
        const s = String((p.stockStatus as any) || '').toLowerCase().trim()
        const qty = (p as any).stockQuantity
        const isLow = s === 'low' || s === 'low_stock' || s === 'منخفض' || s === 'مخزون منخفض' || (qty != null && Number(qty) > 0 && Number(qty) <= 3)
        if (!isLow) return null
        if (qty != null && Number(i.quantity) > Number(qty)) {
          return `${p.productName} (متبقي ${qty})`
        }
        return null
      })
      .filter(Boolean) as string[]
    if (lowStockBreaches.length > 0) {
      toast(`⚠️ الكمية تتجاوز المتاح في المخزون: ${lowStockBreaches.join('، ')}`, {
        icon: '📉',
        duration: 6000,
        style: { background: '#fffbeb', color: '#92400e', border: '1px solid #fde68a' },
      })
    }

    if (form.orderStatus === 'لاغي' && !form.cancellationReason) {
      return toast.error('اختر سبب الإلغاء')
    }

    if (form.orderStatus === 'حجز' && !form.scheduledDate) {
      return toast.error('اختر تاريخ الحجز')
    }

    setIsSaving(true)

    try {
      // Phase 2H — when photos/attachments haven't been loaded from the
      // server yet, we MUST NOT send csAttachments in the payload. The
      // server's PUT handler treats "no csAttachments key" as "keep the
      // existing DB value", but treats "csAttachments: []" as "wipe them".
      // form.csAttachments would be [] in that case → data loss risk.
      const { csAttachments: formCsAttachments, ...formSansAttachments } = form
      const shouldSendAttachments = photosLoaded || mode === 'create'

      const payload: any = {
        ...(shouldSendAttachments ? form : formSansAttachments),
        isScheduled: form.orderStatus === 'حجز',
        deliveryArea: resolvedDeliveryArea,
        deliverySubArea: form.deliverySubArea || '',
        items: validItems.map(({ ratePerKg: _clientOnlyRate, ...line }) => line),
        discountCode: appliedDiscount?.code || null,
        manualDiscountType: manualDiscountType || null,
        manualDiscountValue: manualDiscountType ? manualDiscountValueRaw : null,
        manualDiscountReason: manualDiscountType ? manualDiscountReason.trim() : null,
        walletUsed,
        createdBy: user?.name || user?.id || 'unknown',
        role: user?.role || '',
      }

      const url = mode === 'create' ? '/api/orders' : `/api/orders/${orderId}`
      const method = mode === 'create' ? 'POST' : 'PUT'

      const response = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })

      if (response.status === 423) {
        const err = await response.json().catch(() => ({}))
        toast.error(err?.error || '🔒 الطلب مقفل ولا يمكن التعديل')
        return
      }

      if (!response.ok) {
        // Refusals that carry their own explanation (empty items, a B2B price
        // that dropped, lock check unavailable) must reach the agent instead
        // of the generic "error while saving" message.
        const err = await response.json().catch(() => ({}))
        if (err?.code || response.status === 503) {
          toast.error(err?.error || 'حدث خطأ أثناء الحفظ', { duration: 10000 })
          return
        }
        throw new Error('Save failed')
      }

      const data = await response.json()
      setDirtyFlag(false)
      // The API may have silently dropped csAttachments if the DB column is
      // missing — surface that loudly so the operator knows to run the
      // migration instead of thinking the photos persisted.
      if (data?.warning) {
        toast.error(data.warning, { duration: 8000 })
      } else {
        toast.success(mode === 'create' ? '✅ تم إنشاء الطلب بنجاح' : '✅ تم تحديث الطلب بنجاح')
      }
      if (mode === 'create') {
        router.push(`/orders/${data.order.id}`)
      } else {
        // Phase 2H — stay on the page after edit (mirrors branch productPhotos
        // flow). router.push to the same URL would trigger an RSC refetch that
        // re-runs the light GET, which returns `csAttachments: []` + a count
        // and re-shows the lazy-load banner — hiding the thumbnails the user
        // just uploaded. Update the saved-count metadata so the banner reflects
        // reality on the NEXT visit, keep photosLoaded=true so the current
        // state stays authoritative, and let the user keep working.
        setSavedCsCount(Array.isArray(form.csAttachments) ? form.csAttachments.length : 0)
        setPhotosLoaded(true)
        // The saved prices are now the baseline; later accidental drops are
        // checked against them again.
        setItems((prev) => (prev.some((i) => i.priceEdited) ? prev.map((i) => (i.priceEdited ? { ...i, priceEdited: false } : i)) : prev))
      }
    } catch {
      toast.error('حدث خطأ أثناء الحفظ')
    } finally {
      setIsSaving(false)
    }
  }

  if (isLoading) {
    return <div className="p-8 text-center text-gray-500">⏳ جاري تحميل النموذج...</div>
  }

  const isLocked =
    mode === 'edit' &&
    !!deliveryData &&
    (deliveryData.deliveryStatus === 'في الطريق' || deliveryData.deliveryStatus === 'تم التوصيل') &&
    user?.role !== 'admin'

  // Order date: admins can freely backdate/forward-date orders; everyone
  // else (CS) is locked to today's date only — no forward-dated orders
  // (until further notice). This is a UI-level gate consistent with the
  // rest of this form's role checks (this app has no server-side role
  // enforcement layer), so it only guards the front-end input.
  const isAdminUser = user?.role === 'admin'
  const todayCairoDate = cairoDateString()

  return (
    <>
    <form onSubmit={handleSubmit} className="space-y-4">
      {isLocked && (
        <div className="bg-amber-50 border border-amber-300 rounded-lg p-4 text-amber-900">
          <p className="font-bold">🔒 هذا الطلب مقفل للتعديل</p>
          <p className="text-sm mt-1">لأن الفرع بدأ التوصيل (الحالة: <span className="font-semibold">{deliveryData?.deliveryStatus}</span>). يمكن للأدمن فقط إجراء تعديلات على بقية الحقول.</p>
          <p className="text-sm mt-1">📎 <span className="font-semibold">يمكنك إضافة أو تعديل المرفقات (الصور والإيصالات) والملاحظات العامة وطريقة الدفع فقط</span> — ثم اضغط "حفظ".</p>
        </div>
      )}
      <details open className="bg-white rounded-lg border border-gray-200 p-4">
        <summary className="font-bold text-gray-900 cursor-pointer">1) بيانات الطلب</summary>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-4">
          <FieldSelect label="نوع الطلب" value={form.orderType} onChange={(v) => updateForm('orderType', v)} options={orderTypes.includes(form.orderType) ? orderTypes : [form.orderType, ...orderTypes]} />
          <FieldInput
            label="تاريخ الطلب"
            type="date"
            value={form.orderDate}
            onChange={(v) => updateForm('orderDate', v)}
            disabled={!isAdminUser}
            min={!isAdminUser ? todayCairoDate : undefined}
            max={!isAdminUser ? todayCairoDate : undefined}
            hint={!isAdminUser ? 'مقفل على تاريخ اليوم لخدمة العملاء — الأدمن فقط يمكنه اختيار تاريخ آخر' : undefined}
          />
          <FieldInput label="الساعة" type="time" value={form.orderTime} onChange={(v) => updateForm('orderTime', v)} />
          <FieldSelect
            label="متلقي الطلب"
            value={form.orderReceiver}
            onChange={(v) => updateForm('orderReceiver', v)}
            options={orderReceivers.includes(form.orderReceiver) ? orderReceivers : [form.orderReceiver, ...orderReceivers]}
          />
          <FieldSelect
            label="طريقة الطلب"
            value={form.orderMethod}
            onChange={(v) => updateForm('orderMethod', v)}
            options={orderMethods.includes(form.orderMethod) ? orderMethods : [form.orderMethod, ...orderMethods]}
          />
        </div>
      </details>

      <details open className="bg-white rounded-lg border border-gray-200 p-4">
        <summary className="font-bold text-gray-900 cursor-pointer">2) بيانات العميل</summary>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1 text-right">رقم الهاتف</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={form.phone}
                onChange={(e) => updateForm('phone', e.target.value)}
                className="flex-1 px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500 text-left"
                dir="ltr"
              />
              <button
                type="button"
                onClick={handleLookupCustomer}
                disabled={isLookupLoading}
                className="px-3 py-2 rounded-lg bg-red-100 text-red-700 hover:bg-red-200"
              >
                {isLookupLoading ? '...' : 'بحث'}
              </button>
            </div>
          </div>

          {/* Customer status banner — always shown after a successful lookup so
              the agent never has to wonder whether the lookup ran. Active
              customers get a green confirmation; warning/suspended get the
              louder coloured warning. */}
          {customerStatus && loadedCustomerId !== null && (
            <div
              className={
                customerStatus.status === 'suspended'
                  ? 'md:col-span-2 border-2 border-red-400 bg-red-50 rounded-lg p-3'
                  : customerStatus.status === 'warning'
                  ? 'md:col-span-2 border-2 border-amber-400 bg-amber-50 rounded-lg p-3'
                  : 'md:col-span-2 border border-green-300 bg-green-50 rounded-lg p-3'
              }
              dir="rtl"
            >
              <div
                className={`font-bold ${
                  customerStatus.status === 'suspended'
                    ? 'text-red-800'
                    : customerStatus.status === 'warning'
                    ? 'text-amber-800'
                    : 'text-green-800'
                }`}
              >
                {customerStatus.status === 'suspended'
                  ? '🛑 عميل موقوف — انتبه قبل إنشاء الطلب'
                  : customerStatus.status === 'warning'
                  ? '⚠️ عميل مُحذَّر — انتبه قبل إنشاء الطلب'
                  : '✅ عميل نشط'}
              </div>
              {customerStatus.reason && customerStatus.status !== 'active' && (
                <div
                  className={`text-sm mt-1 ${
                    customerStatus.status === 'suspended' ? 'text-red-700' : 'text-amber-700'
                  }`}
                >
                  السبب: {customerStatus.reason}
                </div>
              )}
            </div>
          )}

          {/* Wallet credit badge — surfaced after a successful customer lookup
              so the agent immediately sees how much credit is available and
              can offer to apply it as a discount on the current order. */}
          {loadedCustomerId !== null && customerWalletBalance !== null && (
            <div
              className={
                walletAvailable > 0
                  ? 'md:col-span-2 border-2 border-emerald-300 bg-emerald-50 rounded-lg p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2'
                  : 'md:col-span-2 border border-gray-200 bg-gray-50 rounded-lg p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2'
              }
              dir="rtl"
            >
              <div className={walletAvailable > 0 ? 'text-emerald-900' : 'text-gray-700'}>
                <span className="font-bold">💳 رصيد المحفظة:</span>{' '}
                <span className="font-semibold">{walletAvailable.toLocaleString()} ج.م</span>
                {previousWalletUsed > 0 && (
                  <span className="text-xs text-gray-600 mr-2">
                    (يشمل {previousWalletUsed.toLocaleString()} ج.م مستخدم في هذا الطلب)
                  </span>
                )}
              </div>
              {walletAvailable > 0 && walletUsed === 0 && afterVoucher > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const apply = Math.min(walletAvailable, afterVoucher)
                    setDirtyFlag(true)
                    setWalletUsedInput(String(apply))
                  }}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold"
                >
                  تطبيق على الطلب
                </button>
              )}
            </div>
          )}

          <FieldInput label="اسم العميل" value={form.customerName} onChange={(v) => updateForm('customerName', v)} />
          <FieldSelect label="نوع العميل" value={form.customerType} onChange={(v) => updateForm('customerType', v as OrderFormModel['customerType'])} options={CUSTOMER_TYPES} />
          {/* مصدر العميل only matters when acquiring a new customer; for an
              existing (looked-up) customer the original acquisition source is
              already stored on their profile and shouldn't be overwritten. */}
          {form.customerType !== 'قديم' && (
            <FieldSelect
              label="مصدر العميل"
              value={form.customerSource}
              onChange={(v) => updateForm('customerSource', v)}
              options={
                customerSources.includes(form.customerSource) ? customerSources : [form.customerSource, ...customerSources]
              }
            />
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1 text-right">عنوان التوصيل</label>
            <select
              value={form.deliveryAddressId}
              onChange={(e) => handleAddressSelection(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500 text-right"
              dir="rtl"
            >
              {addresses.map((a) => (
                <option key={a.id} value={a.id}>{`${a.addressLabel} - ${a.streetAddress}`}</option>
              ))}
              <option value="__new">إضافة عنوان جديد</option>
            </select>
          </div>

          <FieldInput label="تسمية العنوان" value={form.addressLabel} onChange={(v) => updateForm('addressLabel', v)} />
          <FieldSelect
            label="المنطقة"
            value={form.deliveryArea}
            onChange={(v) => {
              // Switching area clears the sub-area so an incompatible value
              // can't linger and cause the wrong fee to be charged.
              updateForm('deliveryArea', v)
              updateForm('deliverySubArea', '')
            }}
            options={Array.from(new Set(deliveryZones.map((z) => z.area).filter(Boolean)))}
          />
          {subAreaOptions.length > 0 ? (
            <FieldSelect
              label="المنطقة الفرعية"
              value={form.deliverySubArea}
              onChange={(v) => updateForm('deliverySubArea', v)}
              options={['', ...subAreaOptions]}
            />
          ) : (
            <FieldInput
              label="المنطقة الفرعية (اختياري)"
              value={form.deliverySubArea}
              onChange={(v) => updateForm('deliverySubArea', v)}
            />
          )}
          <FieldInput label="العنوان" value={form.streetAddress} onChange={(v) => updateForm('streetAddress', v)} />
          <FieldInput label="رابط Google Maps" value={form.googleMapsLink} onChange={(v) => updateForm('googleMapsLink', v)} dir="ltr" />
        </div>

        {selectedZone && (
          <div className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
            <div>رسوم التوصيل للمنطقة: {baseCustomerDeliveryFee.toLocaleString()} ج.م</div>
            <div>توصيل مجاني عند قيمة طلب: {freeDeliveryValue.toLocaleString()} ج.م</div>
          </div>
        )}
      </details>

      <details open className="bg-white rounded-lg border border-gray-200 p-4">
        <summary className="font-bold text-gray-900 cursor-pointer">3) تفاصيل الطلب</summary>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[980px]">
            <thead className="bg-gray-100">
              <tr>
                <th className="p-2 text-right text-sm">المنتج</th>
                <th className="p-2 text-right text-sm">السعر</th>
                <th className="p-2 text-right text-sm">سعر البرومو</th>
                <th className="p-2 text-right text-sm">الكمية</th>
                <th className="p-2 text-right text-sm">الوزن (كج / جم)</th>
                <th className="p-2 text-right text-sm">{form.orderType === 'B2B' ? 'سعر الوحدة X الوزن' : 'سعر الوحدة'}</th>
                <th className="p-2 text-right text-sm">الإجمالي</th>
                <th className="p-2 text-center text-sm">حذف</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item, index) => {
                const selectedProduct = item.isCustomItem ? null : findProductByName(catalogueProducts, item.productNameInput)
                const lineTotal = (Number(item.quantity) || 0) * (Number(item.unitPrice) || 0)
                const isWeightMode = selectedProduct?.pricingMode === 'weight'
                // Frozen-price display resolution — everything else on this
                // row (unitPrice, lineTotal, subtotal) is already the price
                // the customer committed to, so this cell must be too.
                // Prefer the item's snapshot; only fall back to the current
                // product's price when there's no snapshot yet — i.e. a
                // brand-new row just added/selected (not yet round-tripped
                // through a save), regardless of whether productId has
                // already been set by onProductNameChange (it's set the
                // instant a product is picked, well before Save is clicked).
                // NEVER invent a promo price from the current product for an
                // existing (saved) line — that line already has a snapshot,
                // even if the snapshot's offerPriceSnapshot is null (no promo
                // at save time), so it correctly takes the branch above.
                const displayBase = item.basePriceSnapshot != null
                  ? Number(item.basePriceSnapshot)
                  : Number(selectedProduct?.basePrice || 0)
                const displayOffer = item.offerPriceSnapshot != null
                  ? Number(item.offerPriceSnapshot)
                  : (selectedProduct?.offerPrice != null ? Number(selectedProduct.offerPrice) : null)
                const hasValidOffer =
                  displayOffer != null && displayOffer > 0 && displayBase > 0 && displayOffer < displayBase
                const isB2B = form.orderType === 'B2B'
                // B2B floor: the price can be raised with no ceiling, but
                // can't be dropped below the discounted/offer price (or the
                // base price when there's no active offer). For weight-mode
                // items displayBase/displayOffer are per-kg, so scale the
                // floor by the item's current estimated weight.
                const refFloorPerUnit = hasValidOffer ? (displayOffer as number) : displayBase
                const minUnitPrice = isB2B && selectedProduct
                  ? (isWeightMode
                      ? Math.round(refFloorPerUnit * (Number(item.weightGrams || 0) / 1000) * 100) / 100
                      : refFloorPerUnit)
                  : null
                const pricePerKg = isWeightMode
                  ? effectivePricePerKg({
                      isB2B,
                      // B2B: the line's own agreed rate (e.g. a negotiated 540)
                      // wins over the catalogue price (518) when the weight changes.
                      lineRate: item.ratePerKg,
                      catalogueRate: Number((isB2B ? selectedProduct?.basePrice : (selectedProduct?.offerPrice ?? selectedProduct?.basePrice)) ?? 0),
                    })
                  : 0
                const stockRaw = String((selectedProduct?.stockStatus as any) || 'available').toLowerCase().trim()
                const stockQty = selectedProduct?.stockQuantity
                // Quantity is an OPTIONAL, informational-only field on the
                // branch stock page ("عدد القطع المتاحة (اختياري)") — it must
                // never override an explicit stockStatus. Do not add a
                // `stockQty === 0` clause here again.
                const isOut =
                  stockRaw === 'out' ||
                  stockRaw === 'out_of_stock' ||
                  stockRaw === 'unavailable' ||
                  stockRaw === 'غير متاح'
                const isLow =
                  !isOut &&
                  (stockRaw === 'low' ||
                    stockRaw === 'low_stock' ||
                    stockRaw === 'منخفض' ||
                    stockRaw === 'مخزون منخفض' ||
                    (stockQty != null && Number(stockQty) > 0 && Number(stockQty) <= 3))
                const rowCls = isOut
                  ? 'border-b-2 border-red-300 bg-red-50'
                  : isLow
                  ? 'border-b-2 border-amber-300 bg-amber-50'
                  : 'border-b border-gray-200'
                return (
                  <Fragment key={index}>
                  <tr className={rowCls}>
                    <td className="p-2 align-top">
                      <div className="flex items-center gap-1">
                        {item.isCustomItem ? (
                          <input
                            value={item.productNameInput}
                            onChange={(e) => updateItem(index, { productNameInput: e.target.value })}
                            className="flex-1 px-2 py-1 border rounded border-purple-300 bg-purple-50"
                            placeholder="وصف رسوم الخدمة"
                            dir="rtl"
                          />
                        ) : (
                          <input
                            list={`products-${index}`}
                            value={item.productNameInput}
                            onChange={(e) => onProductNameChange(index, e.target.value)}
                            className={`flex-1 px-2 py-1 border rounded ${selectedProduct?.isTargeted ? 'border-amber-400 bg-amber-50' : ''}`}
                            placeholder="ابحث عن منتج"
                            dir="rtl"
                          />
                        )}
                        {item.isCustomItem && (
                          <span
                            className="shrink-0 px-1.5 py-0.5 rounded bg-purple-500 text-white text-[10px] font-bold"
                            title="رسوم خدمة — أي وصف وأي قيمة"
                          >
                            رسوم خدمة
                          </span>
                        )}
                        {selectedProduct?.isTargeted && (
                          <span
                            className="shrink-0 px-1.5 py-0.5 rounded bg-amber-500 text-white text-[10px] font-bold"
                            title="منتج مستهدف هذا الشهر"
                          >
                            🎯
                          </span>
                        )}
                        {isWeightMode && (
                          <span
                            className="shrink-0 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold border border-amber-300"
                            title="هذا المنتج يُسعّر بالوزن (السعر للكيلو)"
                          >
                            بالكيلو
                          </span>
                        )}
                      </div>
                      {selectedProduct && (isOut || isLow) && (
                        <div
                          className={`mt-1.5 px-2 py-1 rounded-md text-[11px] font-bold border-2 text-center ${
                            isOut
                              ? 'bg-red-600 text-white border-red-700'
                              : 'bg-amber-500 text-white border-amber-600'
                          }`}
                          title={isOut ? 'غير متاح' : 'مخزون منخفض'}
                        >
                          {isOut
                            ? '⛔ غير متاح'
                            : `⚠️ مخزون منخفض${selectedProduct.stockQuantity != null ? ` — متبقي ${selectedProduct.stockQuantity}` : ''}`}
                        </div>
                      )}
                      {!item.isCustomItem && (
                        <datalist id={`products-${index}`}>
                          {catalogueProducts.map((p) => (
                            <option key={p.id} value={p.productName} />
                          ))}
                        </datalist>
                      )}
                    </td>
                    <td className="p-2 text-sm text-gray-700 whitespace-nowrap">
                      {selectedProduct
                        ? `${displayBase.toLocaleString()} ج.م${isWeightMode ? ' / كج' : ''}`
                        : '--'}
                    </td>
                    <td className="p-2 text-sm whitespace-nowrap">
                      {hasValidOffer ? (
                        <span className="inline-flex items-center gap-1">
                          <span className="text-red-600 font-bold">
                            {(displayOffer as number).toLocaleString()} ج.م
                          </span>
                          <span className="text-xs text-red-600 font-semibold">
                            -{(((displayBase - (displayOffer as number)) / displayBase) * 100).toFixed(0)}%
                          </span>
                        </span>
                      ) : (
                        <span className="text-gray-400">--</span>
                      )}
                    </td>
                    <td className="p-2">
                      <input
                        type="number"
                        min={1}
                        value={item.quantity}
                        onChange={(e) => updateItem(index, { quantity: Number(e.target.value) || 1 })}
                        className="w-20 px-2 py-1 border rounded text-left"
                        dir="ltr"
                      />
                      {item.originalQuantity != null && Number(item.originalQuantity) !== Number(item.quantity) && (
                        <div className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold rounded bg-blue-50 text-blue-700 border border-blue-200" title="تم تعديل الكمية من الفرع">
                          فرع: {item.originalQuantity} → {item.quantity}
                        </div>
                      )}
                    </td>
                    <td className="p-2">
                      {isWeightMode ? (
                        <div className="flex flex-col items-stretch gap-1">
                          <div className="flex items-center gap-1">
                            <WeightKgInput
                              grams={item.weightGrams}
                              pricePerKg={pricePerKg}
                              onChange={(next) => updateItem(index, next)}
                            />
                            <span className="text-[11px] text-gray-600">كج</span>
                          </div>
                          <span className="text-[10px] text-amber-700 font-semibold">تقديري، يُحدد بعد الوزن</span>
                          {item.originalWeightGrams != null && Number(item.originalWeightGrams) !== Number(item.weightGrams) && (
                            <span className="inline-flex w-fit items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold rounded bg-blue-50 text-blue-700 border border-blue-200" title="تم تحديث الوزن بعد الوزن الفعلي بالفرع">
                              فرع: {(Number(item.originalWeightGrams) / 1000).toFixed(2)} → {(Number(item.weightGrams) / 1000).toFixed(2)} كج
                            </span>
                          )}
                        </div>
                      ) : (
                        <div
                          className="w-24 px-2 py-1 text-sm text-gray-700 text-left bg-gray-50 border border-gray-200 rounded"
                          dir="ltr"
                          title="الوزن القياسي للمنتج"
                        >
                          {item.weightGrams ? `${item.weightGrams} جم` : '--'}
                        </div>
                      )}
                    </td>
                    <td className="p-2">
                      <input
                        type="number"
                        min={minUnitPrice ?? undefined}
                        value={item.unitPrice}
                        onChange={(e) => {
                          // Typing a price on a B2B weight line is a deliberate
                          // price decision: remember it as this line's rate per kg
                          // (so a later weight change keeps it) and flag it so the
                          // server accepts a deliberate reduction.
                          const typed = Number(e.target.value) || 0
                          updateItem(index, {
                            unitPrice: typed,
                            ...(isB2B && isWeightMode
                              ? { ratePerKg: lineRatePerKg(typed, item.weightGrams), priceEdited: true }
                              : {}),
                          })
                        }}
                        onBlur={() => {
                          if (minUnitPrice != null && Number(item.unitPrice) < minUnitPrice) {
                            updateItem(index, {
                              unitPrice: minUnitPrice,
                              ...(isB2B && isWeightMode ? { ratePerKg: lineRatePerKg(minUnitPrice, item.weightGrams) } : {}),
                            })
                          }
                        }}
                        readOnly={isWeightMode && !isB2B}
                        title={
                          isWeightMode && !isB2B
                            ? 'يُحتسب تلقائياً: سعر الكيلو × الوزن المقدر'
                            : minUnitPrice != null
                            ? `لا يمكن أن يقل عن ${minUnitPrice.toLocaleString()} ج.م (السعر بعد الخصم)`
                            : undefined
                        }
                        className={`w-24 px-2 py-1 border rounded text-left ${isWeightMode && !isB2B ? 'bg-gray-50 text-gray-700' : ''}`}
                        dir="ltr"
                      />
                    </td>
                    <td className="p-2 text-sm font-semibold text-gray-900">{lineTotal.toLocaleString()} ج.م</td>
                    <td className="p-2 text-center">
                      <button type="button" onClick={() => removeItem(index)} className="px-2 py-1 rounded bg-red-100 text-red-700">✖</button>
                    </td>
                  </tr>
                  {/* Special-instructions row — full-width so it stays visible
                      on mobile without horizontal scrolling. Renders as a
                      multiline textarea with a clear label + highlight when
                      non-empty. */}
                  <tr className={rowCls}>
                    <td colSpan={8} className="p-2 pt-0">
                      <label className="block text-xs font-semibold text-gray-700 mb-1 text-right">
                        📝 تعليمات خاصة {item.specialInstructions ? '✅' : ''}
                      </label>
                      <textarea
                        value={item.specialInstructions}
                        onChange={(e) => updateItem(index, { specialInstructions: e.target.value })}
                        placeholder="أضف ملاحظات للمصنع أو الفرع (اختياري)"
                        rows={2}
                        className={`w-full px-3 py-2 border-2 rounded-lg text-sm resize-y min-h-[56px] ${
                          item.specialInstructions
                            ? 'border-amber-300 bg-amber-50'
                            : 'border-gray-200 bg-white'
                        }`}
                        dir="rtl"
                      />
                    </td>
                  </tr>
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={addItem} className="px-4 py-2 rounded-lg bg-red-100 text-red-700 hover:bg-red-200">
            + إضافة عنصر
          </button>
          {(form.orderType === 'Online' || form.orderType === 'App') && (
            <button type="button" onClick={addCustomItem} className="px-4 py-2 rounded-lg bg-purple-100 text-purple-700 hover:bg-purple-200">
              ➕ إضافة رسوم خدمة
            </button>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-3">
          <SummaryCard label="الإجمالي الفرعي" value={`${subtotal.toLocaleString()} ج.م`} />
          <SummaryCard label="رسوم التوصيل" value={`${deliveryFee.toLocaleString()} ج.م`} />
          <SummaryCard
            label={
              walletUsed > 0
                ? 'الإجمالي بعد الخصم والرصيد'
                : discountAmount > 0
                  ? 'الإجمالي بعد الخصم'
                  : 'الإجمالي الكلي'
            }
            value={`${netTotal.toLocaleString()} ج.م`}
            highlight
          />
        </div>

        <div className="mt-3 rounded-lg border-2 border-amber-200 bg-amber-50 p-3">
          <div className="text-sm font-semibold text-amber-900 mb-2">🏷️ كود الخصم</div>
            {appliedDiscount ? (
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div className="text-sm text-amber-900">
                  <span className="font-bold">{appliedDiscount.code}</span> —{' '}
                  {(() => {
                    // Prefer the code's real rule (survives reopen); fall back
                    // to whatever was captured when the code was applied.
                    const info = discountCodeInfo[appliedDiscount.code.toUpperCase()]
                    const isPercent = info ? info.type === 'percent' : appliedDiscount.type === 'percent'
                    const pct = info ? info.amount : appliedDiscount.value
                    return isPercent
                      ? `خصم ${pct}% (${discountAmount.toLocaleString()} ج.م)`
                      : `خصم ${discountAmount.toLocaleString()} ج.م`
                  })()}
                </div>
                <button
                  type="button"
                  onClick={handleClearDiscount}
                  className="w-full sm:w-auto px-3 py-2 rounded-lg bg-red-100 text-red-700 hover:bg-red-200 text-sm font-semibold min-h-[40px]"
                >
                  ✖ إزالة
                </button>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={discountCodeInput}
                  onChange={(e) => setDiscountCodeInput(e.target.value.toUpperCase())}
                  placeholder="أدخل كود الخصم"
                  className="flex-1 px-3 py-2 border border-amber-300 rounded-lg text-left bg-white focus:outline-none focus:ring-2 focus:ring-amber-400"
                  dir="ltr"
                />
                <button
                  type="button"
                  onClick={handleApplyDiscount}
                  disabled={isCheckingDiscount}
                  className="w-full sm:w-auto px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-semibold min-h-[40px]"
                >
                  {isCheckingDiscount ? '...' : 'تطبيق'}
                </button>
              </div>
            )}
          </div>

        {form.orderType === 'B2B' && (
          <div className="mt-3 rounded-lg border-2 border-sky-200 bg-sky-50 p-3">
            <div className="text-sm font-semibold text-sky-900 mb-2">🤝 خصم بالتفاوض (B2B)</div>
            <div className="flex flex-col sm:flex-row gap-2">
              <select
                value={manualDiscountType}
                onChange={(e) => {
                  const next = e.target.value as '' | 'percent' | 'fixed'
                  setManualDiscountType(next)
                  if (!next) {
                    setManualDiscountValueInput('')
                    setManualDiscountReason('')
                  }
                }}
                className="sm:w-40 px-3 py-2 border border-sky-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-sky-400"
              >
                <option value="">بدون خصم تفاوضي</option>
                <option value="percent">نسبة %</option>
                <option value="fixed">مبلغ ثابت (ج.م)</option>
              </select>
              {manualDiscountType && (
                <input
                  type="number"
                  min={0}
                  max={manualDiscountType === 'percent' ? 100 : undefined}
                  step="1"
                  value={manualDiscountValueInput}
                  onChange={(e) => setManualDiscountValueInput(e.target.value)}
                  placeholder={manualDiscountType === 'percent' ? 'مثال: 10' : 'مثال: 100'}
                  className="flex-1 px-3 py-2 border border-sky-300 rounded-lg text-left bg-white focus:outline-none focus:ring-2 focus:ring-sky-400"
                  dir="ltr"
                />
              )}
            </div>
            {manualDiscountType && (
              <>
                <input
                  type="text"
                  value={manualDiscountReason}
                  onChange={(e) => setManualDiscountReason(e.target.value)}
                  placeholder="سبب الخصم (مطلوب)"
                  className="mt-2 w-full px-3 py-2 border border-sky-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-sky-400"
                />
                {manualDiscountAmount > 0 && (
                  <p className="mt-1 text-xs text-sky-800">
                    قيمة الخصم التفاوضي: <span className="font-bold">{manualDiscountAmount.toLocaleString()} ج.م</span>
                  </p>
                )}
              </>
            )}
          </div>
        )}

        {selectedZone && freeDeliveryValue > 0 && (
          <p className="mt-2 text-xs text-gray-600 text-right">
            {subtotal >= freeDeliveryValue
              ? '✅ تم تطبيق التوصيل المجاني لأن الطلب وصل الحد الأدنى.'
              : `التوصيل مجاني عند ${freeDeliveryValue.toLocaleString()} ج.م`}
          </p>
        )}

        {/* Wallet credit applier — only shown if the looked-up customer has
            a wallet balance to spend. Wallet is applied on top of any
            voucher and capped to the remaining-owed amount. */}
        {loadedCustomerId !== null && customerWalletBalance !== null && walletAvailable > 0 && (
          <div className="mt-3 rounded-lg border-2 border-emerald-200 bg-emerald-50 p-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-2">
              <div className="text-sm font-semibold text-emerald-900">
                💳 خصم من رصيد المحفظة
              </div>
              <div className="text-xs text-emerald-800">
                المتاح: <span className="font-bold">{walletAvailable.toLocaleString()} ج.م</span>
              </div>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="number"
                min={0}
                max={Math.min(walletAvailable, afterVoucher)}
                step="1"
                value={walletUsedInput}
                onChange={(e) => {
                  setDirtyFlag(true)
                  setWalletUsedInput(e.target.value)
                }}
                placeholder="المبلغ المستخدم من الرصيد"
                className="flex-1 px-3 py-2 border border-emerald-300 rounded-lg text-left bg-white focus:outline-none focus:ring-2 focus:ring-emerald-400"
                dir="ltr"
              />
              <button
                type="button"
                onClick={() => {
                  const apply = Math.min(walletAvailable, afterVoucher)
                  setDirtyFlag(true)
                  setWalletUsedInput(String(apply))
                }}
                className="w-full sm:w-auto px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold min-h-[40px]"
              >
                تطبيق الحد الأقصى
              </button>
              {walletUsedInput && (
                <button
                  type="button"
                  onClick={() => {
                    setDirtyFlag(true)
                    setWalletUsedInput('')
                  }}
                  className="w-full sm:w-auto px-3 py-2 rounded-lg bg-red-100 text-red-700 hover:bg-red-200 text-sm font-semibold min-h-[40px]"
                >
                  ✖ إزالة
                </button>
              )}
            </div>
            {walletUsed > 0 && (
              <div className="mt-2 text-xs text-emerald-800">
                ✅ سيتم خصم <span className="font-bold">{walletUsed.toLocaleString()} ج.م</span> من رصيد العميل،
                الرصيد بعد الحفظ: <span className="font-bold">{walletBalanceAfter.toLocaleString()} ج.م</span>
              </div>
            )}
            {walletUsedRaw > walletUsed && (
              <div className="mt-2 text-xs text-red-700">
                ⚠️ تم تقليص المبلغ إلى {walletUsed.toLocaleString()} ج.م
                ({walletUsedRaw > walletAvailable ? 'تجاوز الرصيد المتاح' : 'تجاوز المبلغ المطلوب'})
              </div>
            )}
          </div>
        )}
      </details>

      <details open className="bg-white rounded-lg border border-gray-200 p-4">
        <summary className="font-bold text-gray-900 cursor-pointer">4) الدفع والحالة</summary>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-4">
          <FieldSelect label="طريقة الدفع" value={form.paymentMethod} onChange={(v) => updateForm('paymentMethod', v)} options={paymentMethods.includes(form.paymentMethod) ? paymentMethods : [form.paymentMethod, ...paymentMethods]} />
          <FieldSelect label="حالة الطلب" value={form.orderStatus} onChange={(v) => updateForm('orderStatus', v)} options={orderStatuses.includes(form.orderStatus) ? orderStatuses : [form.orderStatus, ...orderStatuses]} />

          {form.orderStatus === 'لاغي' && (
            <FieldSelect
              label="سبب الإلغاء"
              value={form.cancellationReason}
              onChange={(v) => updateForm('cancellationReason', v as OrderFormModel['cancellationReason'])}
              options={CANCELLATION_REASONS}
            />
          )}

          {form.orderStatus === 'حجز' && (
            <>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 text-right">تاريخ الحجز</label>
                <input
                  type="date"
                  value={form.scheduledDate}
                  onChange={(e) => updateForm('scheduledDate', e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-400"
                  dir="ltr"
                />
              </div>
              <FieldSelect
                label="فترة التوصيل"
                value={form.scheduledTimeSlot}
                onChange={(v) => updateForm('scheduledTimeSlot', v as OrderFormModel['scheduledTimeSlot'])}
                options={['', 'صباحي', 'مسائي', 'ساعة محددة']}
              />
              {form.scheduledTimeSlot === 'ساعة محددة' && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1 text-right">الساعة المحددة</label>
                  <input
                    type="time"
                    value={form.scheduledSpecificTime}
                    onChange={(e) => updateForm('scheduledSpecificTime', e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-400"
                    dir="ltr"
                  />
                </div>
              )}
              {mode === 'edit' && orderId && (
                <div className="md:col-span-2">
                  <button
                    type="button"
                    disabled={isRefreshingPrices}
                    onClick={handleRefreshPrices}
                    className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-sm font-semibold disabled:opacity-60"
                  >
                    {isRefreshingPrices ? 'جارٍ تحديث الأسعار...' : 'تحديث الأسعار لسعر اليوم'}
                  </button>
                  <p className="text-xs text-gray-500 mt-1">
                    يحدّث أسعار منتجات هذا الطلب إلى السعر الحالي — يُستخدم عادة عند تنفيذ/توصيل الحجز فعليًا (يحدث تلقائيًا أيضًا عند وصول تاريخ الحجز)
                  </p>
                </div>
              )}
            </>
          )}

          <div className="md:col-span-2">
            <label className="block text-sm font-medium text-gray-700 mb-1 text-right">ملاحظات</label>
            <textarea
              value={form.notes}
              onChange={(e) => updateForm('notes', e.target.value)}
              rows={2}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500 text-right"
              dir="rtl"
            />
          </div>

          <div className="md:col-span-2 flex items-center gap-2">
            <input type="checkbox" checked={form.followUp} onChange={(e) => updateForm('followUp', e.target.checked)} />
            <span className="text-sm text-gray-700">متابعة لاحقة</span>
          </div>

          {form.followUp && (
            <div className="md:col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-1 text-right">ملاحظات المتابعة</label>
              <textarea
                value={form.followUpNotes}
                onChange={(e) => updateForm('followUpNotes', e.target.value)}
                rows={2}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500 text-right"
                dir="rtl"
              />
            </div>
          )}
        </div>
      </details>

      {/* CS-side attachments — proof of payment screenshots, ID copies,
          bank-transfer receipts, etc. Mirrors the branch's productPhotos
          pattern (data URLs) but exposes a caption per attachment so the
          admin/branch can tell at a glance what each image represents. */}
      <details
        open={
          (form.csAttachments && form.csAttachments.length > 0) ||
          (!photosLoaded && savedCsCount > 0) ||
          false
        }
        className="bg-white rounded-lg border border-emerald-200 p-4"
      >
        <summary className="font-bold text-emerald-900 cursor-pointer">
          📎 مرفقات خدمة العملاء{' '}
          {photosLoaded
            ? form.csAttachments?.length
              ? `(${form.csAttachments.length})`
              : ''
            : savedCsCount > 0
              ? `(${savedCsCount})`
              : ''}
        </summary>
        <div className="mt-3 space-y-3">
          {/* Phase 2H — lazy-load banner. Shows when there are saved
              attachments but their bytes haven't been fetched yet. */}
          {!photosLoaded && savedCsCount > 0 && (
            <div className="flex items-center justify-between bg-blue-50 border border-blue-200 rounded px-3 py-2 text-sm">
              <span className="text-blue-800">
                📎 {savedCsCount} مرفقات محفوظة (لم يتم تحميلها لتوفير البيانات)
              </span>
              <button
                type="button"
                onClick={ensurePhotosLoaded}
                disabled={isLoadingPhotos}
                className="px-3 py-1 rounded bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white text-xs font-semibold"
              >
                {isLoadingPhotos ? '... جاري التحميل' : 'عرض المرفقات'}
              </button>
            </div>
          )}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1 text-right">
              إضافة مرفقات (إيصال تحويل، صورة بطاقة، أي مستند ذي صلة)
            </label>
            <input
              type="file"
              accept="image/*"
              multiple
              onChange={(e) => {
                // Snapshot into a File[] BEFORE clearing the input, so the
                // async handler is not looking at a stale/empty live FileList.
                const captured = e.target.files ? Array.from(e.target.files) : []
                e.target.value = ''
                handleAddCsAttachments(captured)
              }}
              className="w-full text-sm"
            />
            <p className="text-xs text-gray-500 mt-1 text-right">
              حد أقصى 5MB لكل ملف — يمكن رفع أكثر من صورة في المرة الواحدة
            </p>
          </div>

          {form.csAttachments && form.csAttachments.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
              {form.csAttachments.map((att) => (
                <div
                  key={att.id}
                  className="relative border border-gray-200 rounded-lg p-2 bg-gray-50 space-y-2"
                >
                  <button
                    type="button"
                    onClick={() => setLightbox({ src: att.url, alt: att.caption || 'مرفق' })}
                    className="block w-full"
                    title="عرض الصورة"
                  >
                    <img
                      src={att.url}
                      alt={att.caption || 'مرفق'}
                      className="w-full h-28 object-cover rounded border border-gray-300 cursor-zoom-in"
                    />
                  </button>
                  <input
                    type="text"
                    value={att.caption}
                    onChange={(e) => handleUpdateCsAttachmentCaption(att.id, e.target.value)}
                    placeholder="وصف قصير (مثال: إيصال تحويل)"
                    className="w-full px-2 py-1 text-xs border border-gray-300 rounded text-right"
                    dir="rtl"
                  />
                  <div className="flex items-center justify-between text-[10px] text-gray-500">
                    <span>👤 {att.uploadedBy || '—'}</span>
                    <span className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setLightbox({ src: att.url, alt: att.caption || 'مرفق' })}
                        className="text-emerald-700 underline"
                      >
                        🔍 عرض
                      </button>
                      <a
                        href={att.url}
                        download={att.caption ? `${att.caption}.png` : `attachment-${att.id}.png`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-blue-700 underline"
                      >
                        📥 تحميل
                      </a>
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveCsAttachment(att.id)}
                    className="absolute top-1 left-1 bg-red-600 hover:bg-red-700 text-white w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shadow"
                    title="حذف"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </details>

      {deliveryData && mode === 'edit' && (
        <details open className="bg-white rounded-lg border border-blue-200 p-4">
          <summary className="font-bold text-blue-900 cursor-pointer">📍 ملاحظات الفرع والصور</summary>
          <div className="mt-4 space-y-4">
            {deliveryData.deliveryStatus && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 text-right">حالة التوصيل</label>
                <div className="px-3 py-2 bg-gray-100 rounded-lg text-gray-700 text-right">
                  {deliveryData.deliveryStatus}
                </div>
              </div>
            )}

            {deliveryData.branchComments && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 text-right">ملاحظات الفرع</label>
                <div className="px-3 py-2 bg-gray-100 rounded-lg text-gray-700 text-right whitespace-pre-wrap">
                  {deliveryData.branchComments}
                </div>
              </div>
            )}

            {/* Phase 2H — lazy-load banner for branch photos. When photos
                haven't been fetched, we show a button instead of img tags
                so we don't burn egress on views that never scroll here. */}
            {!photosLoaded && (savedProductPhotosCount > 0 || savedHasInvoicePhoto) && (
              <div className="flex items-center justify-between bg-blue-50 border border-blue-200 rounded px-3 py-2 text-sm">
                <span className="text-blue-800">
                  🖼️{' '}
                  {savedProductPhotosCount > 0 && `${savedProductPhotosCount} صور منتجات`}
                  {savedProductPhotosCount > 0 && savedHasInvoicePhoto && ' + '}
                  {savedHasInvoicePhoto && 'صورة فاتورة'}{' '}
                  محفوظة (لم يتم تحميلها لتوفير البيانات)
                </span>
                <button
                  type="button"
                  onClick={ensurePhotosLoaded}
                  disabled={isLoadingPhotos}
                  className="px-3 py-1 rounded bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white text-xs font-semibold"
                >
                  {isLoadingPhotos ? '... جاري التحميل' : 'عرض الصور'}
                </button>
              </div>
            )}

            {deliveryData.productPhotos && deliveryData.productPhotos.length > 0 && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2 text-right">صور المنتجات</label>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  {deliveryData.productPhotos.map((photo, idx) => (
                    <div key={idx} className="space-y-1">
                      <button
                        type="button"
                        onClick={() => setLightbox({ src: photo, alt: `صورة منتج ${idx + 1}` })}
                        className="block w-full"
                        title="عرض الصورة"
                      >
                        <img src={photo} alt={`product-${idx}`} className="w-full h-24 object-cover rounded border border-gray-300 cursor-zoom-in" />
                      </button>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setLightbox({ src: photo, alt: `صورة منتج ${idx + 1}` })}
                          className="flex-1 text-center px-2 py-1 text-xs bg-emerald-100 text-emerald-700 hover:bg-emerald-200 rounded"
                        >
                          🔍 عرض
                        </button>
                        <a
                          href={photo}
                          download={`product-photo-${idx + 1}`}
                          target="_blank"
                          rel="noreferrer"
                          className="flex-1 text-center px-2 py-1 text-xs bg-blue-100 text-blue-700 hover:bg-blue-200 rounded"
                        >
                          📥 تحميل
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {deliveryData.invoicePhoto && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2 text-right">صورة الفاتورة</label>
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setLightbox({ src: deliveryData.invoicePhoto, alt: 'صورة الفاتورة' })}
                    className="block w-full max-w-md"
                    title="عرض صورة الفاتورة"
                  >
                    <img src={deliveryData.invoicePhoto} alt="invoice" className="w-full h-32 object-cover rounded border border-gray-300 cursor-zoom-in" />
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setLightbox({ src: deliveryData.invoicePhoto, alt: 'صورة الفاتورة' })}
                      className="px-3 py-1 text-sm bg-emerald-100 text-emerald-700 hover:bg-emerald-200 rounded"
                    >
                      🔍 عرض
                    </button>
                    <a
                      href={deliveryData.invoicePhoto}
                      download="invoice-photo"
                      target="_blank"
                      rel="noreferrer"
                      className="px-3 py-1 text-sm bg-blue-100 text-blue-700 hover:bg-blue-200 rounded"
                    >
                      📥 تحميل صورة الفاتورة
                    </a>
                  </div>
                </div>
              </div>
            )}

            {deliveryData.deliveredAt && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 text-right">وقت التسليم</label>
                <div className="px-3 py-2 bg-gray-100 rounded-lg text-gray-700 text-right" dir="ltr">
                  {formatCairoFriendly(deliveryData.deliveredAt)}
                </div>
              </div>
            )}
          </div>
        </details>
      )}

      <div className="flex gap-3">
        <button
          type="submit"
          disabled={isSaving}
          title={isLocked ? 'الطلب مقفل — سيتم حفظ المرفقات والملاحظات العامة وطريقة الدفع فقط' : undefined}
          className={`px-5 py-2 rounded-lg disabled:cursor-not-allowed text-white font-semibold ${
            isLocked
              ? 'bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-300'
              : 'bg-red-600 hover:bg-red-700 disabled:bg-red-300'
          }`}
        >
          {isSaving
            ? '... جاري الحفظ'
            : isLocked
              ? '💾 حفظ المرفقات والملاحظات وطريقة الدفع'
              : mode === 'create'
                ? 'حفظ الطلب'
                : 'تحديث الطلب'}
        </button>
        <button type="button" onClick={() => router.push('/orders')} className="px-5 py-2 rounded-lg bg-gray-200 hover:bg-gray-300 text-gray-800 font-semibold">
          رجوع
        </button>
        {mode === 'edit' && orderId && (user?.role === 'admin' || user?.role === 'cs') && (
          <button
            type="button"
            disabled={isSaving}
            onClick={async () => {
              if (!confirm('هل أنت متأكد من حذف هذا الطلب؟ لا يمكن التراجع.')) return
              try {
                const params = new URLSearchParams({
                  role: user?.role || '',
                  by: user?.name || user?.id || 'unknown',
                })
                const res = await fetch(`/api/orders/${orderId}?${params.toString()}`, {
                  method: 'DELETE',
                })
                if (!res.ok) {
                  const data = await res.json().catch(() => ({}))
                  toast.error(data?.error || 'فشل حذف الطلب')
                  return
                }
                toast.success('🗑️ تم حذف الطلب')
                router.push('/orders')
              } catch (err) {
                console.error('[OrderForm] delete failed', err)
                toast.error('فشل حذف الطلب')
              }
            }}
            className="ml-auto px-5 py-2 rounded-lg bg-red-100 hover:bg-red-200 text-red-700 font-semibold disabled:opacity-50"
          >
            🗑️ حذف الطلب
          </button>
        )}
      </div>
    </form>

    {mode === 'edit' && loadedOrderInfo && (
      <div className="mt-4">
        {orderId && (
          <div className="mb-3">
            <AskInChatButton orderId={orderId} orderNo={loadedOrderInfo.appOrderNo} customerName={form.customerName} />
          </div>
        )}
        <WhatsAppShare
          appOrderNo={loadedOrderInfo.appOrderNo}
          orderDate={form.orderDate}
          orderTime={form.orderTime}
          customerName={form.customerName}
          customerPhone={form.phone}
          deliveryArea={form.deliveryArea}
          streetAddress={form.streetAddress}
          googleMapsLink={form.googleMapsLink}
          orderStatus={form.orderStatus}
          paymentMethod={form.paymentMethod}
          orderTotal={orderTotal}
          discountCode={appliedDiscount?.code || null}
          discountAmount={discountAmount}
          netTotal={netTotal}
          notes={form.notes}
          items={items
            .filter((i) => i.productNameInput && Number(i.quantity) > 0)
            .map((i) => {
              const prod = findProductByName(catalogueProducts, i.productNameInput)
              const isWeight = prod?.pricingMode === 'weight'
              return {
                productName: i.productNameInput,
                quantity: Number(i.quantity) || 0,
                unitPrice: Number(i.unitPrice) || 0,
                pricingMode: (isWeight ? 'weight' : 'unit') as 'unit' | 'weight',
                weightGrams: Number(i.weightGrams) || 0,
                // If the branch has logged the original (pre-amend) value,
                // the current weight is the final weighed weight.
                weightConfirmed: i.originalWeightGrams != null,
              }
            })}
          delivery={deliveryData}
        />
      </div>
    )}

    <ImageLightbox src={lightbox?.src ?? null} alt={lightbox?.alt} onClose={() => setLightbox(null)} />
    </>
  )
}

function FieldInput({
  label,
  value,
  onChange,
  type = 'text',
  dir = 'rtl',
  disabled = false,
  min,
  max,
  hint,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  type?: string
  dir?: 'rtl' | 'ltr'
  disabled?: boolean
  min?: string
  max?: string
  hint?: string
}) {
  return (
    <div>
      <label className="block text-sm font-medium text-gray-700 mb-1 text-right">{label}</label>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        min={min}
        max={max}
        className={`w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500 ${disabled ? 'bg-gray-100 text-gray-500 cursor-not-allowed' : ''}`}
        dir={dir}
      />
      {hint && <p className="text-xs text-gray-500 mt-1 text-right">{hint}</p>}
    </div>
  )
}

function FieldSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: string[]
}) {
  return (
    <div>
      <label className="block text-sm font-medium text-gray-700 mb-1 text-right">{label}</label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500 text-right"
        dir="rtl"
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </div>
  )
}

function SummaryCard({ label, value, highlight = false }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className={`rounded-lg border p-3 ${highlight ? 'bg-red-50 border-red-300' : 'bg-gray-50 border-gray-200'}`}>
      <p className="text-xs text-gray-600">{label}</p>
      <p className={`text-lg font-bold ${highlight ? 'text-red-700' : 'text-gray-900'}`}>{value}</p>
    </div>
  )
}
