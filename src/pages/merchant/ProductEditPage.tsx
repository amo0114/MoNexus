import { useEffect, useMemo, useRef, useState } from 'react'
import { saveProductEdits, validateProductEdits } from './productEditor/saveProductEdits'
import {
  emptyForm,
  formFromEditor,
  bindImageRefs,
  writableImage,
  isTemplateKey,
  type EditorForm,
} from './productEditor/editorForm'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, Eye, Loader2, Package, Sparkles } from 'lucide-react'
import { getApiErrorMessage } from '../../api/error'
import {
  catalogApi,
  mapInsertedEditorImageToWriteRef,
  type CatalogAdapter,
  type DescriptionImageWriteRef,
  type ProductEditorActor,
  type ProductEditorDto,
  type ProductEditorOffer,
  type ProductEditorPublicationIssue,
} from '../../api/catalog'
import { uploadImage, UploadError } from '../../api/uploads'
import { updateMerchantOffer, uploadDeliveryFile } from '../../api/merchant'
import type { RichTextInsertedImage } from '../../components/catalog/RichTextEditor'
import {
  PRODUCT_STATUS,
  TEMPLATE_KEYS,
  type CategoryRegistryItem,
  type ProductTemplateDefinition,
  type TemplateKey,
} from '../../types/catalog'
import { useAppStore } from '../../stores/appStore'
import ProductPublicationChecklist from '../../components/catalog/ProductPublicationChecklist'
import ProductContentSuggestionDialog from '../../components/catalog/ProductContentSuggestionDialog'
import LivePreviewSandbox, { type LivePreviewOffer, type LivePreviewProductData } from '../../components/merchant/LivePreviewSandbox'
import EmptyState from '../../components/ui/EmptyState'
import { Skeleton } from '../../components/ui/Skeleton'

import { pickFileFromInput } from '../../utils/pickFileFromInput'

import { draftsFromOffers, type OfferStructuredDraft } from './productEditor/offerDrafts'
import ProductInformationSection from './productEditor/ProductInformationSection'
import OfferEditingSection from './productEditor/OfferEditingSection'
import PurchaseFormSection from './productEditor/PurchaseFormSection'
import { focusEditorAnchor, resolveEditorFocus } from './productEditor/editorFocus'
import type { AgentProposal } from '../../api/merchant/agent'
import { useAgentSessionKey } from '../../components/merchant/agent/useMerchantAgent'
import { useMerchantAgentStore } from '../../stores/merchantAgent'
import { parseEditorFocus, parsePositiveId } from '../../components/merchant/workbench/navigation'
import { createLatestRequestGuard } from '../../utils/latestRequest'
import { useTabActions } from '../../auth/adminAccess'

const STATUS_LABEL: Record<string, string> = {
  [PRODUCT_STATUS.DRAFT]: '草稿',
  [PRODUCT_STATUS.ACTIVE]: '已发布',
  [PRODUCT_STATUS.INACTIVE]: '已下架',
}

interface Props {
  actor: ProductEditorActor
  adapter?: CatalogAdapter
}

export default function ProductEditPage({ actor, adapter = catalogApi }: Props) {
  const adminCan = useTabActions('products')
  const adminLacks = (action: 'manageVideos' | 'uploadImage') => actor === 'admin' && !adminCan(action)
  const { id: idParam } = useParams()
  const productId = Number(idParam)
  const validId = Number.isInteger(productId) && productId > 0
  const navigate = useNavigate()
  const location = useLocation()
  const showToast = useAppStore((s) => s.showToast)
  const appliedFocusRef = useRef<string | null>(null)
  const [focusNotice, setFocusNotice] = useState<string | null>(null)
  // SPEC-MERCHANT-AGENT-001 §7.2 — agent proposal handed over in memory only.
  const agentSessionKey = useAgentSessionKey()
  const agentHandoffTakenRef = useRef(false)
  const [agentProposal, setAgentProposal] = useState<AgentProposal | null>(null)
  const [agentNotice, setAgentNotice] = useState<string | null>(null)

  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(!validId)
  const [loadError, setLoadError] = useState(false)
  const [videoBusy, setVideoBusy] = useState(false)
  const [videoMerchantId, setVideoMerchantId] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const bindingRef = useRef(false)
  const [bindingOfferId, setBindingOfferId] = useState<number | null>(null)
  const [offerFileById, setOfferFileById] = useState<Record<number, File | null>>({})
  const [offerFileLabelById, setOfferFileLabelById] = useState<Record<number, string>>({})

  const [contentVersion, setContentVersion] = useState(1)
  // Product the editor state belongs to; other state lags one load behind a route change.
  const [editorProductId, setEditorProductId] = useState<number | null>(null)
  // Only the latest editor load may publish: a slow response for a product the
  // route already left must not replace the current form.
  const editorLoadGuard = useRef(createLatestRequestGuard()).current
  const [status, setStatus] = useState<string>(PRODUCT_STATUS.DRAFT)
  const [templateKey, setTemplateKey] = useState<TemplateKey | null>(null)
  const [savedTemplateKey, setSavedTemplateKey] = useState<TemplateKey | null>(null)
  const [offerDrafts, setOfferDrafts] = useState<Record<number, OfferStructuredDraft>>({})
  const [offerDraftsBaseline, setOfferDraftsBaseline] = useState('')
  const [offerConflictLabels, setOfferConflictLabels] = useState<string[]>([])
  const [capabilities, setCapabilities] = useState<ProductEditorDto['capabilities'] | null>(null)
  const [isXboardProduct, setIsXboardProduct] = useState(false)
  const [suggestionOpen, setSuggestionOpen] = useState(false)
  const [offers, setOffers] = useState<ProductEditorDto['offers']>([])
  const [publicationIssues, setPublicationIssues] = useState<ProductEditorPublicationIssue[]>([])
  const [templates, setTemplates] = useState<ProductTemplateDefinition[]>([])
  const [categories, setCategories] = useState<CategoryRegistryItem[]>([])
  const [form, setForm] = useState<EditorForm>(emptyForm())
  const [baseline, setBaseline] = useState('')
  const [imageKeys, setImageKeys] = useState<Record<string, string>>({})
  const [descriptionImages, setDescriptionImages] = useState<DescriptionImageWriteRef[]>([])
  const [descriptionImagesTouched, setDescriptionImagesTouched] = useState(false)
  const descriptionImageInputRef = useRef<HTMLInputElement>(null)

  const backPath = actor === 'admin' ? '/admin' : '/merchant'
  const offerStructuredDirty = offerDraftsBaseline !== '' && JSON.stringify(offerDrafts) !== offerDraftsBaseline
  const dirty = (baseline !== '' && JSON.stringify(form) !== baseline)
    || descriptionImagesTouched
    || templateKey !== savedTemplateKey
    || (actor === 'merchant' && offerStructuredDirty)
  const selectedTemplate = useMemo(
    () => templates.find(template => template.key === templateKey) ?? null,
    [templates, templateKey],
  )
  const templateLocked = savedTemplateKey != null
  const fieldMode = status === PRODUCT_STATUS.ACTIVE ? 'publish' : 'draft'
  const canEdit = capabilities?.editContent !== false
  const unresolvedImages = form.images.some(image => !writableImage(image, imageKeys))
  const checklistIssues = publicationIssues.map(issue => ({
    code: issue.code,
    field: issue.path ?? '',
    offerId: null as number | null,
  }))

  const [activeViewTab, setActiveViewTab] = useState<'form' | 'preview'>('form')

  const selectedCategory = useMemo(
    () => categories.find(c => c.id === form.categoryId) ?? null,
    [categories, form.categoryId],
  )

  const previewOffers: LivePreviewOffer[] = useMemo(() => {
    return offers.map(o => ({
      id: o.id,
      name: o.name,
      price: o.price,
      originalPrice: o.originalPrice ?? null,
      deliveryMode: o.deliveryMode,
      stockMode: o.stockMode,
      validityDays: o.validityDays ?? null,
    }))
  }, [offers])

  const previewData: LivePreviewProductData = useMemo(() => {
    const primaryOffer = offers[0]
    return {
      name: form.name,
      price: primaryOffer?.price ?? '0',
      originalPrice: primaryOffer?.originalPrice ?? null,
      description: form.description,
      richDescription: form.richDescription,
      images: form.images.map(img => img.url),
      categoryName: selectedCategory?.label ?? null,
      templateName: selectedTemplate?.label ?? null,
      deliveryMode: primaryOffer?.deliveryMode,
      offers: previewOffers,
      details: form.details,
    }
  }, [form.name, form.description, form.richDescription, form.images, selectedCategory, selectedTemplate, offers, previewOffers, form.details])

  function applyEditor(dto: ProductEditorDto) {
    setVideoMerchantId(dto.product.merchantId)
    const next = formFromEditor(dto)
    setForm(next)
    setBaseline(JSON.stringify(next))
    setImageKeys({})
    setDescriptionImages(Array.isArray(dto.product.descriptionImages) ? dto.product.descriptionImages : [])
    setDescriptionImagesTouched(false)
    setContentVersion(dto.product.contentVersion)
    setEditorProductId(dto.product.id)
    setStatus(dto.product.status)
    const nextTemplateKey = isTemplateKey(dto.product.templateKey) ? dto.product.templateKey : null
    setTemplateKey(nextTemplateKey)
    setSavedTemplateKey(nextTemplateKey)
    setCapabilities(dto.capabilities)
    setIsXboardProduct(dto.sourceDescription != null)
    setOffers(dto.offers)
    const drafts = draftsFromOffers(dto.offers)
    setOfferDrafts(drafts)
    setOfferDraftsBaseline(JSON.stringify(drafts))
    setOfferConflictLabels([])
    setPublicationIssues(dto.publicationIssues)
    setOfferFileById({})
    setOfferFileLabelById({})
    setBindingOfferId(null)
  }

  async function loadEditor() {
    const canCommit = editorLoadGuard.begin()
    if (!validId) {
      setNotFound(true)
      setLoading(false)
      return
    }
    setLoading(true)
    setLoadError(false)
    setNotFound(false)
    try {
      const [dto, registry, cats] = await Promise.all([
        adapter.getEditor(actor, productId),
        adapter.listProductTemplates().catch(() => null),
        adapter.listActiveCategories().catch(() => null),
      ])
      if (!canCommit()) return
      applyEditor(dto)
      if (registry) {
        const byKey = new Map(registry.templates.map(template => [template.key, template]))
        setTemplates(TEMPLATE_KEYS.flatMap(key => {
          const template = byKey.get(key)
          return template ? [template] : []
        }))
      }
      if (cats) setCategories(cats)
    } catch (err) {
      if (!canCommit()) return
      if (isNotFoundError(err)) {
        setNotFound(true)
      } else {
        setLoadError(true)
        showToast(getApiErrorMessage(err, '加载编辑器失败，请重试'), 'error')
      }
    } finally {
      if (canCommit()) setLoading(false)
    }
  }

  useEffect(() => {
    void loadEditor()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actor, productId])

  // A taken proposal belongs to one product and session (browser history keeps
  // this page mounted across products): drop it when either changes.
  useEffect(() => {
    agentHandoffTakenRef.current = false
    setAgentProposal(null)
    setAgentNotice(null)
  }, [productId, agentSessionKey])

  useEffect(() => {
    if (actor !== 'merchant' || loading || notFound || loadError || editorProductId !== productId || agentHandoffTakenRef.current) return
    agentHandoffTakenRef.current = true
    const handoff = useMerchantAgentStore.getState().takeHandoff(productId, agentSessionKey)
    if (!handoff) return
    if (!handoff.usable) {
      setAgentNotice('经营助手的文案提案已过期，请回到经营助手重新生成。')
    } else if (!capabilities?.editContent || dirty || handoff.proposal.basedOnContentVersion !== contentVersion) {
      // Never apply a proposal over newer content or unsaved edits.
      setAgentNotice('商品内容已变化或有未保存的修改，这份文案提案已失效，请回到经营助手重新生成。')
    } else {
      setAgentProposal(handoff.proposal)
    }
  }, [actor, loading, notFound, loadError, editorProductId, productId, agentSessionKey, capabilities, dirty, contentVersion])

  // Workbench deep link (Spec §8.1): ?focus=…&offerId=… positions the editor
  // once per URL after the freshly loaded editor DTO is rendered. Positioning
  // never edits, saves or publishes anything.
  useEffect(() => {
    if (loading || notFound || loadError) return
    const params = new URLSearchParams(location.search)
    if (!params.has('focus') && !params.has('offerId')) return
    const key = `${productId}:${location.search}`
    if (appliedFocusRef.current === key) return
    appliedFocusRef.current = key
    const target = resolveEditorFocus({
      focus: parseEditorFocus(params.get('focus')),
      focusProvided: params.has('focus'),
      offerId: parsePositiveId(params.get('offerId')),
      offerIdProvided: params.has('offerId'),
      offerIds: offers.map(offer => offer.id),
      hasAttributes: selectedTemplate != null,
      canShowOffers: capabilities?.manageOffers === true,
    })
    setActiveViewTab(target.inPreview ? 'preview' : 'form')
    setFocusNotice(target.notice)
    requestAnimationFrame(() => {
      if (!focusEditorAnchor(target.anchor)) {
        setActiveViewTab('preview')
        setFocusNotice('目标区域暂不可用，已显示发布检查。')
        requestAnimationFrame(() => { focusEditorAnchor('publication-checklist') })
      }
    })
  }, [loading, notFound, loadError, location.search, productId, offers, selectedTemplate, capabilities])

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirty) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  function handleBack() {
    if (dirty && !window.confirm('有未保存的修改，确定离开？')) return
    navigate(backPath)
  }

  async function handleInsertDescriptionImage(): Promise<RichTextInsertedImage | null> {
    if (descriptionImages.length >= 12) {
      showToast('图文详情最多插入 12 张图片', 'error')
      return null
    }
    const file = await pickFileFromInput(descriptionImageInputRef.current)
    if (!file) return null
    try {
      const result = await uploadImage(file)
      const mapped = mapInsertedEditorImageToWriteRef({ src: result.url, objectKey: result.key })
      if (!mapped) return null
      setDescriptionImages(prev => [...prev, mapped])
      setDescriptionImagesTouched(true)
      return { src: mapped.src, objectKey: result.key }
    } catch (err) {
      const msg = err instanceof UploadError
        ? err.message
        : getApiErrorMessage(err, '图片上传失败')
      showToast(msg, 'error')
      return null
    }
  }

  async function handleBindOfferFile(offer: ProductEditorOffer) {
    if (actor !== 'merchant' || !validId || !canEdit || bindingRef.current || savingRef.current) return
    const file = offerFileById[offer.id]
    if (!file) {
      showToast('请先选择交付文件', 'error')
      return
    }

    bindingRef.current = true
    setBindingOfferId(offer.id)
    try {
      const uploaded = await uploadDeliveryFile(file)
      const updated = await updateMerchantOffer(productId, offer.id, {
        fixedFileId: uploaded.id,
        ...(typeof offer.checkoutVersion === 'string'
          ? { expectedCheckoutVersion: offer.checkoutVersion }
          : {}),
      })
      setOffers(prev => prev.map(item => (
        item.id === offer.id
          ? {
              ...item,
              fixedFileId: uploaded.id,
              ...(typeof updated.checkoutVersion === 'string'
                ? { checkoutVersion: updated.checkoutVersion }
                : {}),
            }
          : item
      )))
      setOfferFileLabelById(prev => ({ ...prev, [offer.id]: uploaded.fileName }))
      setOfferFileById(prev => ({ ...prev, [offer.id]: null }))
      showToast('交付文件已挂载')
      try {
        const fresh = await adapter.getEditor(actor, productId)
        setOffers(fresh.offers)
        setPublicationIssues(fresh.publicationIssues)
      } catch {
        // Bind already succeeded; checklist refresh is best-effort.
      }
    } catch (err) {
      showToast(getApiErrorMessage(err, '挂载交付文件失败'), 'error')
    } finally {
      bindingRef.current = false
      setBindingOfferId(null)
    }
  }

  async function handleSave() {
    // Never write one product's form to another product's route.
    if (!validId || savingRef.current || videoBusy || !canEdit || editorProductId !== productId) return
    const input = {
      adapter, actor, productId, form, contentVersion, baseline, templateKey, savedTemplateKey,
      selectedTemplate, imageKeys, descriptionImages, descriptionImagesTouched, offers,
      offerDrafts, offerDraftsBaseline, offerStructuredDirty,
    }
    const error = validateProductEdits(input)
    if (error) {
      showToast(error, 'error')
      return
    }
    savingRef.current = true
    setSaving(true)
    try {
      const result = await saveProductEdits(input, {
        onContentSaved: (version, assigningTemplate) => {
          setContentVersion(version)
          setBaseline(JSON.stringify(form))
          setDescriptionImagesTouched(false)
          if (assigningTemplate) setSavedTemplateKey(templateKey)
        },
        onOffersSaved: (nextOffers, nextBaseline) => {
          setOffers(nextOffers)
          setOfferDraftsBaseline(nextBaseline)
        },
      })
      if (result.kind === 'conflict') {
        const { recovery, code } = result
        if (recovery) {
          const { editor, drafts, conflictLabels } = recovery
          setContentVersion(editor.product.contentVersion)
          setStatus(editor.product.status)
          setCapabilities(editor.capabilities)
          setPublicationIssues(editor.publicationIssues)
          setOfferDrafts(drafts)
          setOfferConflictLabels(conflictLabels)
          setOffers(editor.offers)
          setOfferDraftsBaseline(JSON.stringify(draftsFromOffers(editor.offers)))
          const conflictNote = conflictLabels.length > 0
            ? `（冲突字段：${conflictLabels.join('、')}）`
            : ''
          showToast(
            code === 'CHECKOUT_CHANGED'
              ? `规格已更新，已保留你输入的内容，请核对后再次保存${conflictNote}`
              : `商品内容已更新，规格草稿已核对，请再次保存${conflictNote}`,
            'error',
          )
        } else {
          showToast(
            code === 'CHECKOUT_CHANGED'
              ? '规格已更新，已保留你输入的内容，请核对后再次保存'
              : '商品内容已更新，已刷新版本号，请再次保存',
            'error',
          )
        }
        return
      }
      if (actor === 'merchant' && offerStructuredDirty) setOfferConflictLabels([])
      showToast('商品内容已保存')
    } catch (err) {
      showToast(getApiErrorMessage(err, '保存失败，请重试'), 'error')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="pb-16 fade-in space-y-5" data-testid="product-edit-page" role="status" aria-label="正在加载编辑器">
        <Skeleton className="h-5 w-16" />
        <div className="space-y-2">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <div className="card space-y-4">
          <Skeleton className="h-11 w-full rounded-lg" />
          <Skeleton className="h-28 w-full rounded-lg" />
          <Skeleton className="h-11 w-40 rounded-lg" />
        </div>
      </div>
    )
  }

  if (notFound) {
    return (
      <div className="pb-16 fade-in" data-testid="product-edit-page">
        <EmptyState
          icon={Package}
          title="商品不存在"
          description="该商品不存在，或你没有编辑权限。"
          action={
            <button type="button" className="btn-secondary" onClick={() => navigate(backPath)} data-testid="product-edit-back">
              返回
            </button>
          }
        />
      </div>
    )
  }

  if (loadError) {
    return (
      <div className="pb-16 fade-in" data-testid="product-edit-page">
        <EmptyState
          icon={Package}
          title="加载失败"
          description="无法加载商品编辑器，请重试。"
          action={
            <button type="button" className="btn-primary" onClick={() => void loadEditor()} data-testid="product-edit-retry">
              重试
            </button>
          }
        />
      </div>
    )
  }

  const busy = saving || videoBusy || bindingOfferId != null || !canEdit

  return (
    <div className="pb-24 sm:pb-16 fade-in" data-testid="product-edit-page">
      <button
        type="button"
        onClick={handleBack}
        className="flex items-center gap-1 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)] mb-4 cursor-pointer"
        data-testid="product-edit-back"
      >
        <ArrowLeft className="w-4 h-4" /> 返回
      </button>

      <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
        <div>
          <h1 className="font-heading text-2xl font-bold text-[var(--color-text)]">编辑商品</h1>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">
            按分节更新展示内容。套餐与可售资源仍使用列表中的既有入口。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className="inline-flex items-center rounded-full border border-[var(--color-border)] bg-[var(--color-background)] px-2.5 py-1 font-bold"
            data-testid="product-edit-status"
          >
            {STATUS_LABEL[status] ?? status}
          </span>
          <span
            className="inline-flex items-center rounded-full border border-[var(--color-border)] px-2.5 py-1 font-mono"
            data-testid="product-edit-content-version"
          >
            v{contentVersion}
          </span>
          {dirty && (
            <span className="text-[var(--color-warning)] font-bold" data-testid="product-edit-dirty">
              未保存
            </span>
          )}
        </div>
      </div>

      {agentNotice && (
        <p className="mb-4 rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-3 py-2 text-sm text-[var(--color-warning-text)]" role="status" data-testid="product-edit-agent-notice">
          {agentNotice}
        </p>
      )}

      {focusNotice && (
        <p className="mb-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text)]" role="status" data-testid="product-edit-focus-notice">
          {focusNotice}
        </p>
      )}

      {/* Mid-Screen & Mobile Tab Switcher (768px - 1023px) (REQ-P7 §4.2) */}
      <div className="flex lg:hidden mb-6 border-b border-[var(--color-border)] gap-2" data-testid="product-edit-view-tabs">
        <button
          type="button"
          onClick={() => setActiveViewTab('form')}
          className={`pb-2.5 px-4 text-sm font-bold border-b-2 transition-colors cursor-pointer ${
            activeViewTab === 'form'
              ? 'border-[var(--color-primary)] text-[var(--color-primary)]'
              : 'border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text)]'
          }`}
          data-testid="product-edit-tab-form"
        >
          编辑内容
        </button>
        <button
          type="button"
          onClick={() => setActiveViewTab('preview')}
          className={`pb-2.5 px-4 text-sm font-bold border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
            activeViewTab === 'preview'
              ? 'border-[var(--color-primary)] text-[var(--color-primary)]'
              : 'border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text)]'
          }`}
          data-testid="product-edit-tab-preview"
        >
          <Eye className="w-3.5 h-3.5" /> 买家端预览
        </button>
      </div>

      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-8 lg:items-start">
        <div className={`space-y-6 ${activeViewTab === 'preview' ? 'hidden lg:block' : 'block'}`}>
          <ProductInformationSection
            video={adminLacks('manageVideos') ? undefined : { value: form.promoVideo, onChange: promoVideo => setForm(prev => ({ ...prev, promoVideo })), onBusyChange: setVideoBusy, actor, merchantId: videoMerchantId, disabled: saving || !canEdit }}
            images={form.images.map(image => image.url)}
            imageKeys={imageKeys}
            onImagesChange={(next) => {
              setForm(prev => {
                const urls = typeof next === 'function' ? next(prev.images.map(image => image.url)) : next
                return { ...prev, images: bindImageRefs(urls, prev.images, imageKeys) }
              })
            }}
            onImageKeysChange={setImageKeys}
            unresolvedImages={unresolvedImages}
            disabled={busy}
            imageUploadDisabled={adminLacks('uploadImage')}
            name={form.name}
            onNameChange={(name) => setForm(prev => ({ ...prev, name }))}
            description={form.description}
            onDescriptionChange={(description) => setForm(prev => ({ ...prev, description }))}
            richDescription={form.richDescription}
            onRichDescriptionChange={(richDescription) => setForm(prev => ({ ...prev, richDescription }))}
            attributes={form.attributes}
            onAttributesChange={(attributes) => setForm(prev => ({ ...prev, attributes }))}
            details={form.details}
            onDetailsChange={(details) => setForm(prev => ({ ...prev, details }))}
            visibility={form.visibility}
            onVisibilityChange={(visibility) => setForm(prev => ({ ...prev, visibility }))}
            categories={categories}
            categoryId={form.categoryId}
            onCategoryIdChange={(categoryId) => setForm(prev => ({ ...prev, categoryId }))}
            templates={templates}
            templateKey={templateKey}
            onTemplateKeyChange={(next) => setTemplateKey(isTemplateKey(next) ? next : null)}
            selectedTemplate={selectedTemplate}
            savedTemplateKey={savedTemplateKey}
            templateLocked={templateLocked}
            fieldMode={fieldMode}
            onInsertDescriptionImage={handleInsertDescriptionImage}
          />

          {capabilities?.aiContentSuggestion && (
            <section
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
              data-testid="product-edit-ai-suggestion"
            >
              <div className="text-sm">
                <p className="font-bold text-[var(--color-text)]">AI 整理说明</p>
                <p className="text-[var(--color-text-muted)]">
                  {dirty ? '请先保存或放弃未保存的修改' : '基于已配置的商品信息整理简介、亮点、使用说明、须知与常见问题'}
                </p>
              </div>
              <button
                type="button"
                className="btn-secondary min-h-11 px-4"
                disabled={busy || dirty}
                onClick={() => setSuggestionOpen(true)}
                data-testid="product-edit-ai-suggestion-open"
              >
                <Sparkles className="mr-1 h-4 w-4" />
                AI 整理说明
              </button>
            </section>
          )}

          {capabilities?.manageOffers && (
            <OfferEditingSection
              actor={actor}
              offers={offers}
              busy={busy}
              bindingOfferId={bindingOfferId}
              conflictLabels={offerConflictLabels}
              selectedTemplate={selectedTemplate}
              productAttributes={form.attributes}
              offerDrafts={offerDrafts}
              offerFileLabelById={offerFileLabelById}
              onOfferFileChange={(offerId, file) => {
                setOfferFileById(prev => ({ ...prev, [offerId]: file }))
              }}
              onBindOfferFile={(offer) => void handleBindOfferFile(offer)}
              onDraftChange={(offerId, draft, patch) => {
                setOfferDrafts(prev => ({
                  ...prev,
                  [offerId]: { ...(prev[offerId] ?? draft), ...patch },
                }))
              }}
            />
          )}

          <PurchaseFormSection
            fields={form.purchaseForm}
            onChange={(purchaseForm) => setForm(prev => ({ ...prev, purchaseForm }))}
          />

          {capabilities?.adoptSourceDescription && (
            <p className="text-sm text-[var(--color-text-muted)]" data-testid="product-edit-source-note">
              上游介绍请在商品列表使用「检查上游介绍」，本页不重复该流程。
            </p>
          )}

          <input
            ref={descriptionImageInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            data-testid="product-edit-description-image-input"
          />

          {/* The form is long; keep the save action and its state in reach. */}
          <div className="sticky bottom-3 max-md:bottom-[calc(var(--tabbar-h)+var(--safe-bottom)+0.5rem)] z-20 flex items-center justify-end gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-glass-bg)] px-4 py-3 shadow-lg backdrop-blur-md scroll-mb-24">
            <span className="mr-auto text-xs text-[var(--color-text-muted)]" aria-live="polite">
              {saving ? '正在保存…' : dirty ? '有未保存的修改' : '所有修改已保存'}
            </span>
            <button
              type="button"
              className="btn-primary px-6 py-2.5 disabled:opacity-40 scroll-mb-24"
              onClick={() => void handleSave()}
              disabled={busy || !dirty}
              data-testid="product-edit-save"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              {saving ? '保存中…' : '保存内容'}
            </button>
          </div>
        </div>

        <ProductContentSuggestionDialog
          open={suggestionOpen}
          actor={actor}
          productId={productId}
          contentVersion={contentVersion}
          canUseUpstream={actor === 'admin' && isXboardProduct}
          current={{ description: form.description, details: form.details }}
          onApply={(patch) => setForm(prev => ({
            ...prev,
            description: patch.description ?? prev.description,
            details: { ...prev.details, ...patch.details },
          }))}
          onClose={() => setSuggestionOpen(false)}
          onReload={() => {
            setSuggestionOpen(false)
            void loadEditor()
          }}
          onUnavailable={() => setCapabilities(prev => (prev ? { ...prev, aiContentSuggestion: false } : prev))}
        />

        {agentProposal && agentProposal.productId === productId && editorProductId === productId && (
          <ProductContentSuggestionDialog
            open
            actor={actor}
            productId={productId}
            contentVersion={contentVersion}
            canUseUpstream={false}
            current={{ description: form.description, details: form.details }}
            preset={agentProposal}
            onApply={(patch) => setForm(prev => ({
              ...prev,
              description: patch.description ?? prev.description,
              details: { ...prev.details, ...patch.details },
            }))}
            onClose={() => setAgentProposal(null)}
            onReload={() => setAgentProposal(null)}
            onUnavailable={() => setAgentProposal(null)}
          />
        )}

        <aside className={`mt-6 lg:mt-0 lg:sticky lg:top-[calc(var(--navbar-current-h)+1rem)] space-y-6 ${activeViewTab === 'form' ? 'hidden lg:block' : 'block'}`}>
          <LivePreviewSandbox product={previewData} />
          <ProductPublicationChecklist issues={checklistIssues} ready={checklistIssues.length === 0} />
        </aside>
      </div>
    </div>
  )
}

function isNotFoundError(error: unknown): boolean {
  const status = (error as { response?: { status?: number } } | undefined)?.response?.status
  return status === 404
}
