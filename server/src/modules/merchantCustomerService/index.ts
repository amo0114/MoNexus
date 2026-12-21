export {
  readMerchantCsConfig,
  readMerchantCsServiceHoursBatch,
  type MerchantCsConfigReadSnapshot,
} from './readConfig.js'

export {
  parsePublishedFaqItemsSnapshot,
  readPublishedKnowledgeSnapshot,
  type PublishedKnowledgeSnapshot,
} from './readPublishedKnowledge.js'

export {
  CS_CONTENT_HASH_VERSION,
  CS_DRAFT_HASH_VERSION,
  computeDraftHash,
  computeFaqItemContentHash,
  diffPublishedFaqItems,
  freezeFaqItemsForVersion,
  normalizeFaqDraftItem,
  type KnowledgeFaqDiff,
  type NormalizedCsDraft,
  type NormalizedCsFaqDraftItem,
  type PublishedCsFaqItem,
} from './contentHash.js'

export {
  CS_DRAFT_PROMPT_VERSION,
  CS_DRAFT_VALIDATOR_VERSION,
  buildDraftAssistAiContext,
  type DraftAssistAiPayload,
  type DraftAssistSource,
} from './draftAiContext.js'

export {
  CS_PREVIEW_PROMPT_VERSION,
  CS_PREVIEW_SUITE_VERSION,
  buildPreviewCaseAiContext,
  type BuiltPreviewAiContext,
  type PreviewAiContextPayload,
} from './previewAiContext.js'

export {
  getMerchantCsConfigDetail,
  getMerchantCsKnowledgeVersion,
  getMerchantStaffCsSummary,
  listMerchantCsKnowledgeVersions,
  publishMerchantCsKnowledge,
  rollbackMerchantCsKnowledgeVersion,
  saveMerchantCsDraft,
  setMerchantCsAiPaused,
  updateMerchantCsSwitches,
} from './configService.js'

export { generateMerchantCsDraftSuggestion } from './draftAssist.js'
export {
  confirmMerchantCsPreviewPass,
  runMerchantCsPreviewSuite,
  type EphemeralPreviewCaseView,
  type PersistedPreviewCaseOutcome,
} from './preview.js'

export {
  adminCsConfigRouter,
  merchantCsConfigRouter,
} from './routes.js'
