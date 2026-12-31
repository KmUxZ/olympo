// Athena · ajustes: los tipos que comparten las secciones.
export interface S { enabled: boolean; assistantName: string; businessAbout: string; tone: string; shippingPolicy: string; paymentPolicy: string; extraRules: string; dataRequest: string; welcomeMessage: string; dailyBudgetUsd: number; replyWaitSeconds: number | null; shippingCost: number; shippingCostBogota: number | null; noCoverage: string; homeOnly: string; prepayFrom: number | null; noCoverageMessage: string; homeOnlyMessage: string; model: string; audioToHuman?: boolean; boostEnabled: boolean; boostDailyLimit: number; createOrders: boolean; orderDestination: 'hermes' | 'formulario'; formHomeUrl: string; formOfficeUrl: string; formSeller: string; formPage: string; formHomeSheetUrl: string; formOfficeSheetUrl: string }
export interface FormsCheck { forms: { kind: 'domicilio' | 'oficina'; ok: boolean; title: string; problems: string[] }[]; categories: string[]; pages: string[] }
/** Saldo de IA: lo recargado menos lo gastado desde la primera recarga. */
export interface AiBalance { loadedUsd: number; spentUsd: number; leftUsd: number; perDayUsd: number; daysLeft: number | null; since: string }
/** «alcanza para unos 14 días», «se acabó»… */
export const balanceText = (b: AiBalance) => (b.leftUsd <= 0 ? 'se acabó: hay que recargar' : b.daysLeft === null ? 'sin gasto aún' : b.daysLeft < 1 ? 'alcanza para menos de un día' : b.daysLeft === 1 ? 'alcanza para 1 día' : `alcanza para unos ${b.daysLeft} días`);
export const balanceTone = (b: AiBalance): 'danger' | 'warn' | 'ok' => (b.leftUsd <= 0 ? 'danger' : b.daysLeft !== null && b.daysLeft <= 3 ? 'warn' : 'ok');
export interface Health { balance: AiBalance | null; spendTodayUsd: number; budgetUsd: number; overBudget: boolean; lines: { id: string; name: string; problem: string }[]; warnings: string[] }
export interface Line { id: string; name: string; pageId: string; hasToken: boolean; enabled: boolean; since: string | null; checkedAt: string | null; status: string; dailyLimit: number; today: number; total: number; liveEnabled: boolean; liveOverStaff: boolean; liveSince: string | null; liveFrom: string; liveTo: string; liveToday: number; liveTotal: number; welcomeMessage: string; formPage: string; formPages: string[]; skipHermes: boolean; quietTag: string; handoffTag: string; sweepTimes: string[]; sweepStatus: string; adsBackfill: string; onlyProducts: string[]; adsOnly: boolean; adChats: number; webhookUrl: string | null; webhookAt: string | null }
export const MODEL_LABEL: Record<string, string> = {
  'claude-opus-5-5': 'Claude Opus 5.5 · el más capaz (recomendado)',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5 · más rápido y económico',
  'claude-haiku-5-5': 'Claude Haiku 5.5 · el más económico',
};
/** Nombre corto del modelo, para los resúmenes. */
export const modelShort = (m: string) => (MODEL_LABEL[m] ?? m).split(' · ')[0];
