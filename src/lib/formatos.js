// Formatos de exibição compartilhados. Datas "AAAA-MM-DD" ganham T12:00 para não mudar de dia por fuso.
export const dia = (iso, vazio = '') => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('pt-BR') : vazio);
export const quando = (iso) => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
export const reais = (centavos) => (centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
