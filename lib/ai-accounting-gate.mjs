// Fail-closed paid-AI accounting clearance gate (Gate 7 / MATC-48).
//
// Paid AI paths (photo styling, Studio user input, catalog research) hold with
// 503 ACCOUNTING_NOT_CLEARED until a versioned, reviewed provider/billing
// integration state is cleared.
//
// Cleared condition (fail closed by default):
//   1. A reviewed accounting version is resolved, either explicitly or through the
//      versioned deployment pointer env MATCHLATCH_AI_ACCOUNTING_CLEARANCE_VERSION.
//   2. That version names a reviewed state in REVIEWED_AI_INTEGRATIONS whose
//      provider/integration, model, scope, monthly budget and alert threshold all
//      match the reviewed approved facts, and
//   3. billing reconciliation is confirmed on that reviewed state (billing.reconciled).
// The cleared condition is versioned and reviewed; a bare enable flag is never used.
// No reviewed version is active until it is explicitly resolved and reconciled.

export const AI_ACCOUNTING_HOLD = Object.freeze({
  code: 'ACCOUNTING_NOT_CLEARED',
  status: 503,
  message: 'AI accounting is not ready. Catalog search remains available.'
});

export const AI_ACCOUNTING_CLEARANCE_VERSION_ENV = 'MATCHLATCH_AI_ACCOUNTING_CLEARANCE_VERSION';

export const AI_ACCOUNTING_BUDGET_USD = 5;
export const AI_ACCOUNTING_ALERT_USD = 3;

export const REVIEWED_AI_INTEGRATIONS = Object.freeze({
  '2026-12-04-openai-private-preview-v1': Object.freeze({
    version: '2026-12-04-openai-private-preview-v1',
    provider: 'openai',
    integration: 'responses-private-preview-key',
    model: 'gpt-5.4-mini',
    apiKeyEnv: 'MATCHLATCH_PREVIEW_OPENAI_API_KEY',
    scope: 'preview',
    budgetUsd: AI_ACCOUNTING_BUDGET_USD,
    alertUsd: AI_ACCOUNTING_ALERT_USD,
    billing: Object.freeze({
      provider: 'openai',
      projectBudgetUsd: AI_ACCOUNTING_BUDGET_USD,
      alertUsd: AI_ACCOUNTING_ALERT_USD,
      reconciled: true
    }),
    reviewedAt: '2026-12-04'
  })
});

export function reviewedAccountingIntegration(version){
  if(typeof version!=='string')return null;
  return Object.prototype.hasOwnProperty.call(REVIEWED_AI_INTEGRATIONS,version)?REVIEWED_AI_INTEGRATIONS[version]:null;
}

export function isReviewedAccountingClearance(state){
  if(!state||typeof state!=='object'||Array.isArray(state))return false;
  if(state.provider!=='openai')return false;
  if(state.integration!=='responses-private-preview-key')return false;
  if(state.model!=='gpt-5.4-mini')return false;
  if(state.apiKeyEnv!=='MATCHLATCH_PREVIEW_OPENAI_API_KEY')return false;
  if(state.scope!=='preview')return false;
  if(!Number.isFinite(state.budgetUsd)||state.budgetUsd!==AI_ACCOUNTING_BUDGET_USD)return false;
  if(!Number.isFinite(state.alertUsd)||state.alertUsd!==AI_ACCOUNTING_ALERT_USD)return false;
  if(!state.billing||state.billing.reconciled!==true)return false;
  if(typeof state.reviewedAt!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(state.reviewedAt))return false;
  return true;
}

export function paidAIAccountingState(version){
  const resolved=typeof version==='string'&&version.length>0
    ?version
    :((typeof process!=='undefined'&&process.env)?process.env[AI_ACCOUNTING_CLEARANCE_VERSION_ENV]??null:null);
  const integration=reviewedAccountingIntegration(resolved);
  const cleared=Boolean(integration)&&isReviewedAccountingClearance(integration);
  if(cleared)return Object.freeze({cleared:true,integration,version:resolved});
  return Object.freeze({cleared:false,integration:null,version:resolved,hold:Object.freeze({...AI_ACCOUNTING_HOLD})});
}

export function paidAIUnavailable(version){
  const state=paidAIAccountingState(version);
  if(state.cleared)return null;
  return state.hold;
}
