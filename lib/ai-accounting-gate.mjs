// SOURCE-ONLY proposal. No runtime/env override: accounting is not cleared.
// Later activation requires separately reviewed provider/billing integration.
export function paidAIUnavailable(){
 return Object.freeze({
  code:'ACCOUNTING_NOT_CLEARED',
  status:503,
  message:'AI accounting is not ready. Catalog search remains available.'
 });
}
