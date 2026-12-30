import { BOARD_EN, BOARD_PT, HOME_EN, HOME_PT, SHARE_EN, SHARE_PT } from "./board-i18n";
import { homeBoard } from "./rows";
import { shareBoard } from "./share-board";

declare const __UI_LANG__: "en" | "pt-BR";

const t = __UI_LANG__ === "pt-BR" ? { ...BOARD_PT, ...SHARE_PT, ...HOME_PT } : { ...BOARD_EN, ...SHARE_EN, ...HOME_EN };

shareBoard("home", t, (view) => homeBoard(t, view), {
  item: { value: "changed_by_name", label: t.groupBy },
  of: (s) => s.changed_by_name ?? t.unknownPublisher,
});
