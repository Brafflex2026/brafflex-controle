import { it, expect } from 'vitest';
import { verificarTexto } from '../worker/barreira.js';

// Valores abaixo são inventados e servem só para testar o padrão.
const recusados = [
  ['CPF', 'cliente 111.444.777-35 aprovou'],
  ['CNPJ', 'empresa 11.222.333/0001-81'],
  ['telefone', 'ligar (11) 91234-5678'],
  ['e-mail', 'falar com fulano@exemplo.com'],
  ['chave de API', 'usar sk-abcdefghijklmnopqrstuvwxyz123456'],
  ['sequência longa', 'a'.repeat(0) + '0123456789abcdef'.repeat(4)],
  ['senha atribuída', 'senha: abc12345'],
  ['token atribuído', 'token = ABCDEF123456'],
  ['paciente nominal', 'paciente Maria Souza voltou'],
  // formas de digitar que antes passavam
  ['CPF sem pontos', 'cpf 11144477735'],
  ['CPF com espaços', 'cpf 111 444 777 35'],
  ['CPF com dígitos largos', 'cpf １１１.４４４.７７７-３５'],
  ['CPF com hífen unicode', 'cpf 111.444.777‑35'],
  ['CPF com caractere invisível', 'cpf 111.444.​777-35'],
  ['CNPJ sem pontuação', 'empresa 11222333000181'],
  ['telefone sem hífen', 'ligar 11912345678'],
  ['telefone com espaço', 'ligar (11) 91234 5678'],
  ['telefone colado ao prefixo', 'tel.(11)91234-5678'],
  ['e-mail com arroba larga', 'fulano＠exemplo.com'],
  ['JWT', 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc-def_123'],
  ['chave sk curta', 'sk-ant-abc12345'],
  ['token sem dois-pontos', 'token abc12345678'],
  ['paciente com partícula', 'Paciente Maria da Silva'],
  ['paciente com dois-pontos', 'Paciente: Maria Souza'],
];

for (const [tipo, texto] of recusados) {
  it(`recusa ${tipo} e não devolve o valor`, () => {
    const r = verificarTexto(texto);
    expect(r).not.toBeNull();
    expect(typeof r.motivo).toBe('string');
    expect(r.motivo).not.toContain(texto);
  });
}

it('recusa dado escondido com caracteres invisíveis (hífen suave, bidi, separador invisível)', () => {
  expect(verificarTexto('cpf 123.456.789-­09')).not.toBeNull();
  expect(verificarTexto('cpf 123.456.789-‪09')).not.toBeNull();
  expect(verificarTexto('fulano⁢@exemplo.com')).not.toBeNull();
  expect(verificarTexto('cpf 111.444.͏777-35')).not.toBeNull();
});

it('texto enorme e hostil é analisado rápido (sem travar o servidor)', () => {
  const casos = [
    'senha' + ' '.repeat(19990) + 'x',
    'a'.repeat(20000),
    'a@' + 'a'.repeat(19990),
    '1'.repeat(20000),
    ('a.'.repeat(10000)),
    '(' .repeat(20000),
  ];
  for (const t of casos) {
    const inicio = performance.now();
    verificarTexto(t);
    expect(performance.now() - inicio).toBeLessThan(250);
  }
});

it('aceita texto comum, inclusive com marcador de paciente', () => {
  expect(verificarTexto('Dermatologista, clínica no centro')).toBeNull();
  expect(verificarTexto('paciente [NOME DE PACIENTE] agendou')).toBeNull();
  expect(verificarTexto('CRM 123456')).toBeNull();
  expect(verificarTexto('Dermatologia e estética, 12 anos de clínica')).toBeNull();
  expect(verificarTexto('paciente Fictício agendou')).toBeNull();
  expect(verificarTexto('')).toBeNull();
});

// S1-01: o texto livre também recusa o que tem cara de credencial (antes só o identificador recusava).
const CREDENCIAIS_FALSAS = [
  ['token da Meta', 'EAAGm0PX4ZCpsBAKZBexemplo123456789012345'],
  ['token do Google (ya29)', 'ya29.a0AfH6SMBexemplo123456'],
  ['segredo do Google (GOCSPX)', 'GOCSPX-abcdefghijklmnopqrstuvwx'],
  ['Bearer', 'Bearer abcdefgh12345678'],
  ['hex de 40', 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3'],
  ['JWT', 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc-def_123'],
  ['sk-', 'sk-abcdefghijklmnopqrstuvwxyz123456'],
  ['AKIA', 'AKIAIOSFODNN7EXAMPLE'],
  ['chave privada', '-----BEGIN RSA PRIVATE KEY-----\nMIIEow'],
];
it.each(CREDENCIAIS_FALSAS)('texto livre recusa credencial: %s (sem repetir o valor)', (_nome, valor) => {
  for (const texto of [valor, `o token é ${valor} ok`, `linha 1\n${valor}`]) {
    const r = verificarTexto(texto);
    expect(r, texto).not.toBeNull();
    expect(r.motivo).toContain('credencial');
    expect(JSON.stringify(r)).not.toContain(valor.slice(0, 20));
  }
});

it.each([
  'Ligar para a Dra. amanhã às 10h',
  'https://exemplo.test/pagina',
  'https://exemplo.test/campanha/verao-2026?utm_source=meta&utm_medium=cpc',
  'campanha 990000000001',
  '3f2b8c1e-9d4a-4e6b-8a7c-1d2e3f4a5b6c',
  'D-304 reaberta, custo R$ 1.234,56 em 19/12/2026',
  'Ver commit abc1234 e a demanda D-304',
  'Bearer de pallbearer: o portador do caixão',
  'Contrato assinado em 2026-12-19, valor R$ 3.500,00 mensal',
  'www.exemplo.com.br/a.b.c e a.b.c.d',
])('texto normal continua passando: %s', (texto) => {
  expect(verificarTexto(texto)).toBeNull();
});
