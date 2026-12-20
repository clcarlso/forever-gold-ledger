import { DEFAULT_AH_CUT_BPS } from "./pricing";

/** Trading assumptions a player can change with /settings. */
export interface TradingSettings {
  ahCutBps: number; // 500 = 5%
  targetRoiBps: number; // 2500 = 25%
  expenseAllowanceBps: number; // 200 = 2% of gross per unit
  reserveBps: number; // 2000 = keep 20% of cash
  positionCapBps: number; // 2500 = max 25% of investable gold in one position
  /** Optional crafting budget override (copper). When null the bucket weights decide. */
  craftBudget: number | null;
  /** Share of typical listed supply we are willing to hold per item. */
  demandShareBps: number; // 2500 = 25% of typical supply
}

export const DEFAULT_TRADING_SETTINGS: TradingSettings = {
  ahCutBps: DEFAULT_AH_CUT_BPS,
  targetRoiBps: 2500,
  expenseAllowanceBps: 200,
  reserveBps: 2000,
  positionCapBps: 2500,
  craftBudget: null,
  demandShareBps: 2500,
};
