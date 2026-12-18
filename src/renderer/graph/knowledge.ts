/** The knowledge strip is a fixed 34 px line whatever the panel height: a percentage would make it taller on a taller window,
 *  which is what made the folded state look odd. */
export const knowledgeHeaderPercent = (panelHeight: number): number => Math.max(2, Math.min(14, (34 / Math.max(panelHeight, 1)) * 100))
