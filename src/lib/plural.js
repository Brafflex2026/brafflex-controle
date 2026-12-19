// "1 aberto" / "2 abertos". Passe só o singular e o plural; o número sai no formato pt-BR.
export const plural = (n, singular, pluralForma) => `${n.toLocaleString('pt-BR')} ${n === 1 ? singular : pluralForma}`;
