declare const __UI_LANG__: "en" | "pt-BR";

/** Counts in the reader's own separators: 1,284 in English, 1.284 in Portuguese. */
const en = new Intl.NumberFormat("en").format;
const pt = new Intl.NumberFormat("pt-BR").format;
export const num = __UI_LANG__ === "pt-BR" ? pt : en;
/** The number a formatted count stands for. */
export const unformat = (text: string | null | undefined) => Number((text ?? "").replace(/\D/g, ""));

export const SHARES_STRINGS_EN = {
  clearSearch: "Clear search", groupByLabel: "Group by", groupNone: "No grouping",
  columnsButton: "Columns", columnsTitle: "Visible columns", columnsDesc: "Choose columns to show on the board.",
  resetWidths: "Reset column widths", resetView: "Reset", loadError: "Refresh failed. Check sign-in.",
  retry: "Retry", loading: "Updating…", rowsPerPage: "Rows", prevPage: "Previous", nextPage: "Next",
  clearAllFilters: "Clear filters", resizeColumn: (c: string) => `Resize ${c} column`, expandGroup: (l: string) => `Toggle group ${l}`,
  statusLabel: "Access", statusAll: "All access", tagsFilterLabel: "Tags", tagsFilterPlaceholder: "Filter by tag…",
  tagsFilterEmpty: "No matching tags", tagFilterLimit: "At most 10 tag filters at once.",
  removeTagFilter: (tag: string) => `Remove tag filter ${tag}`, groupStatus: "Access", groupTag: "Primary tag",
  untagged: "Untagged", colStatus: "Status", colShare: "Share", colViews: "30 days", colUpdated: "Updated",
  settingsLink: "Settings", groupCount: (n: number) => `${en(n)} ${n === 1 ? "share" : "shares"}`,
  showingRange: (s: number, e: number, tot: number) => (tot === 0 ? "0 shares" : `Showing ${en(s)}–${en(e)} of ${en(tot)}`),
  filterByTag: (tag: string) => `Filter by tag ${tag}`, moreTags: (n: number) => `Show ${n} more ${n === 1 ? "tag" : "tags"}`,
  visibility: { private: "Private", restricted: "Restricted", gated: "Gated", public: "Public" },
  searchLabel: "Filter shares", searchPlaceholder: "Search title, slug, tag, or publisher…",
  groupBy: "Published by", unknownPublisher: "Author / unknown",
  emptyFilteredTitle: "No matching shares", emptyFilteredLead: "No shares match your current search or filters.",
  boardCaption: "Your Shares", colVersion: "Version", colBy: "By", paginationLabel: "Shares pagination",
};
export const SHARES_STRINGS_PT: typeof SHARES_STRINGS_EN = {
  clearSearch: "Limpar busca", groupByLabel: "Agrupar por", groupNone: "Sem agrupamento",
  columnsButton: "Colunas", columnsTitle: "Colunas visíveis", columnsDesc: "Escolha quais colunas aparecem no quadro.",
  resetWidths: "Redefinir larguras", resetView: "Limpar", loadError: "Falha. Confira seu login.",
  retry: "Tentar de novo", loading: "Atualizando…", rowsPerPage: "Linhas", prevPage: "Anterior", nextPage: "Próxima",
  clearAllFilters: "Limpar filtros", resizeColumn: (c: string) => `Redimensionar coluna ${c}`, expandGroup: (l: string) => `Alternar grupo ${l}`,
  statusLabel: "Acesso", statusAll: "Todos os acessos", tagsFilterLabel: "Tags", tagsFilterPlaceholder: "Filtrar por tag…",
  tagsFilterEmpty: "Nenhuma tag encontrada", tagFilterLimit: "No máximo 10 filtros de tag por vez.",
  removeTagFilter: (tag: string) => `Remover filtro da tag ${tag}`, groupStatus: "Acesso", groupTag: "Tag principal",
  untagged: "Sem tag", colStatus: "Situação", colShare: "Share", colViews: "30 dias", colUpdated: "Atualizado",
  settingsLink: "Configurações", groupCount: (n: number) => `${pt(n)} ${n === 1 ? "share" : "shares"}`,
  showingRange: (s: number, e: number, tot: number) => (tot === 0 ? "0 shares" : `Mostrando ${pt(s)}–${pt(e)} de ${pt(tot)}`),
  filterByTag: (tag: string) => `Filtrar pela tag ${tag}`, moreTags: (n: number) => `Mostrar mais ${n} ${n === 1 ? "tag" : "tags"}`,
  visibility: { private: "Privado", restricted: "Restrito", gated: "Fechado", public: "Público" },
  searchLabel: "Filtrar shares", searchPlaceholder: "Buscar título, slug, tag ou publicador…",
  groupBy: "Publicado por", unknownPublisher: "Autor / desconhecido",
  emptyFilteredTitle: "Nenhum Share encontrado", emptyFilteredLead: "Nenhum Share corresponde à busca ou aos filtros ativos.",
  boardCaption: "Seus Shares", colVersion: "Versão", colBy: "Por", paginationLabel: "Paginação dos Shares",
};
export const METRICS_STRINGS_EN = {
  clearSearch: "Clear search", groupByLabel: "Group by", groupNone: "No grouping",
  columnsButton: "Columns", columnsTitle: "Visible columns", columnsDesc: "Choose columns to show on the board.",
  resetWidths: "Reset column widths", resetView: "Reset", loadError: "Refresh failed. Check sign-in.",
  retry: "Retry", loading: "Updating…", rowsPerPage: "Rows", prevPage: "Previous", nextPage: "Next",
  clearAllFilters: "Clear filters", resizeColumn: (c: string) => `Resize ${c} column`, expandGroup: (l: string) => `Toggle group ${l}`,
  statusLabel: "Access", statusAll: "All access", tagsFilterLabel: "Tags", tagsFilterPlaceholder: "Filter by tag…",
  tagsFilterEmpty: "No matching tags", tagFilterLimit: "At most 10 tag filters at once.",
  removeTagFilter: (tag: string) => `Remove tag filter ${tag}`, groupStatus: "Access", groupTag: "Primary tag",
  untagged: "Untagged", colStatus: "Status", colShare: "Share", colViews: "30 days", colUpdated: "Updated",
  settingsLink: "Settings", groupCount: (n: number) => `${en(n)} ${n === 1 ? "share" : "shares"}`,
  showingRange: (s: number, e: number, tot: number) => (tot === 0 ? "0 shares" : `Showing ${en(s)}–${en(e)} of ${en(tot)}`),
  filterByTag: (tag: string) => `Filter by tag ${tag}`, moreTags: (n: number) => `Show ${n} more ${n === 1 ? "tag" : "tags"}`,
  visibility: { private: "Private", restricted: "Restricted", gated: "Gated", public: "Public" },
  colTags: "Tags", colTotalViews: "All time", colActions: "Actions", openShare: "Open",
  metrics: {
    searchLabel: "Filter metrics", searchPlaceholder: "Search share title, slug, or tag…", boardCaption: "Share metrics",
    groupActivity: "30-day activity", activityViewed: "Viewed in 30 days", activityQuiet: "No views in 30 days",
    emptyFilteredTitle: "No matching metrics", emptyFilteredLead: "No shares match your current search or filters.",
    paginationLabel: "Metrics pagination",
  },
};
export const METRICS_STRINGS_PT: typeof METRICS_STRINGS_EN = {
  clearSearch: "Limpar busca", groupByLabel: "Agrupar por", groupNone: "Sem agrupamento",
  columnsButton: "Colunas", columnsTitle: "Colunas visíveis", columnsDesc: "Escolha quais colunas aparecem no quadro.",
  resetWidths: "Redefinir larguras", resetView: "Limpar", loadError: "Falha. Confira seu login.",
  retry: "Tentar de novo", loading: "Atualizando…", rowsPerPage: "Linhas", prevPage: "Anterior", nextPage: "Próxima",
  clearAllFilters: "Limpar filtros", resizeColumn: (c: string) => `Redimensionar coluna ${c}`, expandGroup: (l: string) => `Alternar grupo ${l}`,
  statusLabel: "Acesso", statusAll: "Todos os acessos", tagsFilterLabel: "Tags", tagsFilterPlaceholder: "Filtrar por tag…",
  tagsFilterEmpty: "Nenhuma tag encontrada", tagFilterLimit: "No máximo 10 filtros de tag por vez.",
  removeTagFilter: (tag: string) => `Remover filtro da tag ${tag}`, groupStatus: "Acesso", groupTag: "Tag principal",
  untagged: "Sem tag", colStatus: "Situação", colShare: "Share", colViews: "30 dias", colUpdated: "Atualizado",
  settingsLink: "Configurações", groupCount: (n: number) => `${pt(n)} ${n === 1 ? "share" : "shares"}`,
  showingRange: (s: number, e: number, tot: number) => (tot === 0 ? "0 shares" : `Mostrando ${pt(s)}–${pt(e)} de ${pt(tot)}`),
  filterByTag: (tag: string) => `Filtrar pela tag ${tag}`, moreTags: (n: number) => `Mostrar mais ${n} ${n === 1 ? "tag" : "tags"}`,
  visibility: { private: "Privado", restricted: "Restrito", gated: "Fechado", public: "Público" },
  colTags: "Tags", colTotalViews: "Total", colActions: "Ações", openShare: "Abrir",
  metrics: {
    searchLabel: "Filtrar métricas", searchPlaceholder: "Buscar título, slug ou tag…", boardCaption: "Métricas dos Shares",
    groupActivity: "Atividade (30 dias)", activityViewed: "Com acessos em 30 dias", activityQuiet: "Sem acessos em 30 dias",
    emptyFilteredTitle: "Nenhuma métrica encontrada", emptyFilteredLead: "Nenhum Share corresponde à busca ou aos filtros ativos.",
    paginationLabel: "Paginação das métricas",
  },
};
export const TOKENS_STRINGS_EN = {
  clearSearch: "Clear search", groupByLabel: "Group by", groupNone: "No grouping",
  columnsButton: "Columns", columnsTitle: "Visible columns", columnsDesc: "Choose columns to show on the board.",
  resetWidths: "Reset column widths", resetView: "Reset", loadError: "Refresh failed. Check sign-in.",
  retry: "Retry", loading: "Updating…", rowsPerPage: "Rows", prevPage: "Previous", nextPage: "Next",
  clearAllFilters: "Clear filters", resizeColumn: (c: string) => `Resize ${c} column`, expandGroup: (l: string) => `Toggle group ${l}`,
  groupCount: (n: number) => `${en(n)} ${n === 1 ? "token" : "tokens"}`,
  tokens: {
    searchLabel: "Filter tokens", searchPlaceholder: "Search token name or ID…", statusLabel: "Status", statusAll: "All status",
    statusActive: "Active", statusExpired: "Expired", statusRevoked: "Revoked", roleFull: "Full", rolePublisher: "Publisher",
    roleSlugWriter: "Pinned slug", attenuatableBadge: "Ed25519", groupStatus: "Status", boardCaption: "Publishing tokens",
    colName: "Token", colStatus: "Status", colCreated: "Created", colLastUsed: "Last used", colActions: "Actions",
    never: "Never", revoke: "Revoke", revokeConfirm: "Confirm revoke", revokeTitle: "Revoke this token?",
    revokeAsk: (name: string) => `Everything using ${name} stops working on its next request.`,
    revokeNamed: (name: string) => `Revoke ${name}`, cancel: "Cancel",
    emptyFilteredTitle: "No matching tokens", emptyFilteredLead: "No tokens match your current search or filters.",
    groupCount: (n: number) => `${en(n)} ${n === 1 ? "token" : "tokens"}`,
    showingRange: (s: number, e: number, tot: number) => (tot === 0 ? "0 tokens" : `Showing ${en(s)}–${en(e)} of ${en(tot)}`),
    paginationLabel: "Tokens pagination",
  },
};
export const TOKENS_STRINGS_PT: typeof TOKENS_STRINGS_EN = {
  clearSearch: "Limpar busca", groupByLabel: "Agrupar por", groupNone: "Sem agrupamento",
  columnsButton: "Colunas", columnsTitle: "Colunas visíveis", columnsDesc: "Escolha quais colunas aparecem no quadro.",
  resetWidths: "Redefinir larguras", resetView: "Limpar", loadError: "Falha. Confira seu login.",
  retry: "Tentar de novo", loading: "Atualizando…", rowsPerPage: "Linhas", prevPage: "Anterior", nextPage: "Próxima",
  clearAllFilters: "Limpar filtros", resizeColumn: (c: string) => `Redimensionar coluna ${c}`, expandGroup: (l: string) => `Alternar grupo ${l}`,
  groupCount: (n: number) => `${pt(n)} ${n === 1 ? "token" : "tokens"}`,
  tokens: {
    searchLabel: "Filtrar tokens", searchPlaceholder: "Buscar nome ou ID do token…", statusLabel: "Estado", statusAll: "Todos os estados",
    statusActive: "Ativo", statusExpired: "Expirado", statusRevoked: "Revogado", roleFull: "Total", rolePublisher: "Publicador",
    roleSlugWriter: "Slug fixo", attenuatableBadge: "Ed25519", groupStatus: "Estado", boardCaption: "Tokens de publicação",
    colName: "Token", colStatus: "Estado", colCreated: "Criado", colLastUsed: "Último uso", colActions: "Ações",
    never: "Nunca", revoke: "Revogar", revokeConfirm: "Confirmar revogação", revokeTitle: "Revogar este token?",
    revokeAsk: (name: string) => `Quem usa ${name} para de funcionar no próximo pedido.`,
    revokeNamed: (name: string) => `Revogar ${name}`, cancel: "Cancelar",
    emptyFilteredTitle: "Nenhum token encontrado", emptyFilteredLead: "Nenhum token corresponde à busca ou aos filtros ativos.",
    groupCount: (n: number) => `${pt(n)} ${n === 1 ? "token" : "tokens"}`,
    showingRange: (s: number, e: number, tot: number) => (tot === 0 ? "0 tokens" : `Mostrando ${pt(s)}–${pt(e)} de ${pt(tot)}`),
    paginationLabel: "Paginação dos tokens",
  },
};
export type BoardCommonDict = Pick<typeof SHARES_STRINGS_EN, "clearSearch" | "groupByLabel" | "groupNone" | "columnsButton" | "columnsTitle" | "columnsDesc" | "resetWidths" | "resetView" | "loadError" | "retry" | "loading" | "rowsPerPage" | "prevPage" | "nextPage" | "clearAllFilters" | "resizeColumn" | "expandGroup">;
export type TagFilterDict = Pick<typeof SHARES_STRINGS_EN, "tagsFilterLabel" | "tagsFilterPlaceholder" | "tagsFilterEmpty" | "removeTagFilter">;
