import { BOARD_EN, BOARD_PT, METRICS_EN, METRICS_PT, SHARE_EN, SHARE_PT } from "./board-i18n";
import { metricsBoard } from "./rows";
import { shareBoard } from "./share-board";

declare const __UI_LANG__: "en" | "pt-BR";

const t = __UI_LANG__ === "pt-BR" ? { ...BOARD_PT, ...SHARE_PT, ...METRICS_PT } : { ...BOARD_EN, ...SHARE_EN, ...METRICS_EN };

shareBoard("metrics", t, (view) => metricsBoard(t, view), {
  item: { value: "activity", label: t.groupActivity },
  of: (s) => (s.views_recent > 0 ? t.activityViewed : t.activityQuiet),
});
