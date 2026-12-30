import { html, type Part } from "./table.ts";

/** Counts in the reader's own separators: 1,284 in English, 1.284 in Portuguese. */
const en = new Intl.NumberFormat("en").format;
const pt = new Intl.NumberFormat("pt-BR").format;
/** The number a formatted count stands for. */
export const unformat = (text: string | null | undefined) => Number((text ?? "").replace(/\D/g, ""));

/** What every board says. */
export const BOARD_EN = {
  num: en, clearSearch: "Clear search", groupByLabel: "Group by", groupNone: "No grouping",
  columnsButton: "Columns", columnsTitle: "Visible columns", columnsDesc: "Choose columns to show on the board.",
  resetWidths: "Reset column widths", resetView: "Reset", loadError: "Refresh failed. Check sign-in.",
  retry: "Retry", loading: "Updating…", rowsPerPage: "Rows", prevPage: "Previous", nextPage: "Next",
  clearAllFilters: "Clear filters", resizeColumn: (c: string) => `Resize ${c} column`, expandGroup: (l: string) => `Toggle group ${l}`,
  showing: (s: number, e: number, tot: number) => `Showing ${en(s)}–${en(e)} of ${en(tot)}`,
  pageOf: (page: number, pages: number) => `${en(page)} / ${en(pages)}`,
};
export const BOARD_PT: typeof BOARD_EN = {
  num: pt, clearSearch: "Limpar busca", groupByLabel: "Agrupar por", groupNone: "Sem agrupamento",
  columnsButton: "Colunas", columnsTitle: "Colunas visíveis", columnsDesc: "Escolha quais colunas aparecem no quadro.",
  resetWidths: "Redefinir larguras", resetView: "Limpar", loadError: "Falha. Confira seu login.",
  retry: "Tentar de novo", loading: "Atualizando…", rowsPerPage: "Linhas", prevPage: "Anterior", nextPage: "Próxima",
  clearAllFilters: "Limpar filtros", resizeColumn: (c: string) => `Redimensionar coluna ${c}`, expandGroup: (l: string) => `Alternar grupo ${l}`,
  showing: (s: number, e: number, tot: number) => `Mostrando ${pt(s)}–${pt(e)} de ${pt(tot)}`,
  pageOf: (page: number, pages: number) => `${pt(page)} / ${pt(pages)}`,
};

/** What the two boards of Shares say: the home and the metrics. */
export const SHARE_EN = {
  noun: (n: number) => (n === 1 ? "share" : "shares"),
  statusLabel: "Access", statusAll: "All access", tagsFilterLabel: "Tags", tagsFilterPlaceholder: "Filter by tag…",
  tagsFilterEmpty: "No matching tags", tagFilterLimit: "At most 10 tag filters at once.",
  removeTagFilter: (tag: string) => `Remove tag filter ${tag}`, groupStatus: "Access", groupTag: "Primary tag",
  untagged: "Untagged", colStatus: "Status", colShare: "Share", colViews: "30 days", colUpdated: "Updated",
  settingsLink: "Settings", moreTags: (n: number) => `Show ${n} more ${n === 1 ? "tag" : "tags"}`,
  visibility: { private: "Private", restricted: "Restricted", gated: "Gated", public: "Public" },
};
export const SHARE_PT: typeof SHARE_EN = {
  noun: (n: number) => (n === 1 ? "share" : "shares"),
  statusLabel: "Acesso", statusAll: "Todos os acessos", tagsFilterLabel: "Tags", tagsFilterPlaceholder: "Filtrar por tag…",
  tagsFilterEmpty: "Nenhuma tag encontrada", tagFilterLimit: "No máximo 10 filtros de tag por vez.",
  removeTagFilter: (tag: string) => `Remover filtro da tag ${tag}`, groupStatus: "Acesso", groupTag: "Tag principal",
  untagged: "Sem tag", colStatus: "Situação", colShare: "Share", colViews: "30 dias", colUpdated: "Atualizado",
  settingsLink: "Configurações", moreTags: (n: number) => `Mostrar mais ${n} ${n === 1 ? "tag" : "tags"}`,
  visibility: { private: "Privado", restricted: "Restrito", gated: "Fechado", public: "Público" },
};

export const HOME_EN = {
  searchLabel: "Filter shares", searchPlaceholder: "Search title, slug, tag, or publisher…",
  groupBy: "Published by", unknownPublisher: "Author / unknown",
  emptyFilteredTitle: "No matching shares", emptyFilteredLead: "No shares match your current search or filters.",
  boardCaption: "Your Shares", colVersion: "Version", colBy: "By", paginationLabel: "Shares pagination",
};
export const HOME_PT: typeof HOME_EN = {
  searchLabel: "Filtrar shares", searchPlaceholder: "Buscar título, slug, tag ou publicador…",
  groupBy: "Publicado por", unknownPublisher: "Autor / desconhecido",
  emptyFilteredTitle: "Nenhum Share encontrado", emptyFilteredLead: "Nenhum Share corresponde à busca ou aos filtros ativos.",
  boardCaption: "Seus Shares", colVersion: "Versão", colBy: "Por", paginationLabel: "Paginação dos Shares",
};

export const METRICS_EN = {
  colTotalViews: "All time", colActions: "Actions", openShare: "Open",
  searchLabel: "Filter metrics", searchPlaceholder: "Search share title, slug, or tag…", boardCaption: "Share metrics",
  groupActivity: "30-day activity", activityViewed: "Viewed in 30 days", activityQuiet: "No views in 30 days",
  emptyFilteredTitle: "No matching metrics", emptyFilteredLead: "No shares match your current search or filters.",
  paginationLabel: "Metrics pagination",
};
export const METRICS_PT: typeof METRICS_EN = {
  colTotalViews: "Total", colActions: "Ações", openShare: "Abrir",
  searchLabel: "Filtrar métricas", searchPlaceholder: "Buscar título, slug ou tag…", boardCaption: "Métricas dos Shares",
  groupActivity: "Atividade (30 dias)", activityViewed: "Com acessos em 30 dias", activityQuiet: "Sem acessos em 30 dias",
  emptyFilteredTitle: "Nenhuma métrica encontrada", emptyFilteredLead: "Nenhum Share corresponde à busca ou aos filtros ativos.",
  paginationLabel: "Paginação das métricas",
};

export const TOKENS_EN = {
  noun: (n: number) => (n === 1 ? "token" : "tokens"),
  searchLabel: "Filter tokens", searchPlaceholder: "Search token name or ID…", statusLabel: "Status", statusAll: "All status",
  active: "Active", expired: "Expired", revoked: "Revoked", roleFull: "Full", rolePublisher: "Publisher",
  roleSlugWriter: "Pinned slug", groupStatus: "Status", boardCaption: "Publishing tokens",
  colName: "Token", colStatus: "Status", colCreated: "Created", colLastUsed: "Last used", colActions: "Actions",
  never: "Never", revoke: "Revoke", revokeConfirm: "Confirm revoke", revokeKeep: "Keep it", revokeTitle: "Revoke this token?",
  revokeAsk: (name: string): Part => html`Publishers using <strong>${name}</strong> stop working on their next request.`,
  revokeNamed: (name: string) => `Revoke ${name}`,
  emptyFilteredTitle: "No matching tokens", emptyFilteredLead: "No tokens match your current search or filters.",
  paginationLabel: "Tokens pagination",
};
export const TOKENS_PT: typeof TOKENS_EN = {
  noun: (n: number) => (n === 1 ? "token" : "tokens"),
  searchLabel: "Filtrar tokens", searchPlaceholder: "Buscar nome ou ID do token…", statusLabel: "Estado", statusAll: "Todos os estados",
  active: "Ativo", expired: "Expirado", revoked: "Revogado", roleFull: "Total", rolePublisher: "Publicador",
  roleSlugWriter: "Slug fixo", groupStatus: "Estado", boardCaption: "Tokens de publicação",
  colName: "Token", colStatus: "Estado", colCreated: "Criado", colLastUsed: "Último uso", colActions: "Ações",
  never: "Nunca", revoke: "Revogar", revokeConfirm: "Confirmar revogação", revokeKeep: "Manter", revokeTitle: "Revogar este token?",
  revokeAsk: (name: string): Part => html`Quem usa <strong>${name}</strong> para de funcionar no próximo pedido.`,
  revokeNamed: (name: string) => `Revogar ${name}`,
  emptyFilteredTitle: "Nenhum token encontrado", emptyFilteredLead: "Nenhum token corresponde à busca ou aos filtros ativos.",
  paginationLabel: "Paginação dos tokens",
};

export type BoardDict = typeof BOARD_EN;
export type ShareDict = BoardDict & typeof SHARE_EN;
export type HomeDict = ShareDict & typeof HOME_EN;
export type MetricsDict = ShareDict & typeof METRICS_EN;
export type TokensDict = BoardDict & typeof TOKENS_EN;
export type TagFilterDict = Pick<ShareDict, "num" | "tagsFilterLabel" | "tagsFilterPlaceholder" | "tagsFilterEmpty" | "removeTagFilter">;
