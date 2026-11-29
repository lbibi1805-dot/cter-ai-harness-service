import { WarningSeverity } from '../../domain';

export const INSPECT_MAX_COLUMNS = 60;
export const INSPECT_MAX_WARNINGS = 25;
/** Columns per table listed in the model's context summary. */
export const SUMMARY_MAX_COLUMNS = 40;

export const SEVERITY_ICON: Record<WarningSeverity, string> = {
  [WarningSeverity.HIGH]: '🔴',
  [WarningSeverity.WARNING]: '🟠',
  [WarningSeverity.INFO]: '🔵',
};
