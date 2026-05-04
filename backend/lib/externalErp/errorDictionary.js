// backend/lib/externalErp/errorDictionary.js
//
// v12 — Dicionário de erros ExternalErp → mensagem amigável + sugestão de ação.
//
// O ExternalErp retorna mensagens técnicas que não dizem ao usuário o que fazer.
// Esse módulo detecta padrões nas mensagens e as traduz pra texto claro
// com orientação de próximo passo.
//
// Exemplos reais observados em produção (abril/2026):
//   "Existe mais uma pessoa com este Cnpj/Cpf cadastrado no sistema"
//     → "CNPJ do fornecedor está cadastrado duas vezes no ExternalErp. Peça pro
//        time fiscal consolidar o cadastro (aba Pessoa)."
//   "Não foi possível resgatar os dados do documento gerado. Usuário não
//    está autorizado"
//     → "O usuário da integração não tem permissão pra consultar esse
//        documento. Pedir pro admin ExternalErp revisar as permissões."
//
// Uso:
//   const { traduzirErroExternalErp } = require("./errorDictionary");
//   const erro = traduzirErroExternalErp(respostaExternalErp);
//   // erro = { codigo, titulo, mensagem, acao, severidade } | null

"use strict";

/**
 * Cada entrada do dicionário:
 *   - pattern: regex OU array de regex (match em qualquer uma conta)
 *   - codigo: identificador curto pra logs/métricas
 *   - titulo: frase curta (até 60 chars), aparece como header de alerta
 *   - mensagem: explicação do que aconteceu, em português claro
 *   - acao: o que o usuário (ou quem ele deve acionar) precisa fazer
 *   - severidade: "info" | "warn" | "error" | "blocker"
 *       - info: é uma observação, nada quebrou
 *       - warn: algo fora do normal mas a integração seguiu
 *       - error: a integração falhou mas é recuperável
 *       - blocker: a integração falhou e precisa ação externa (fiscal/TI/ExternalErp)
 */
const DICIONARIO = [
  // ---------------------------------------------------------------------------
  // Cadastro de Pessoa (fornecedor) duplicado no ExternalErp
  // ---------------------------------------------------------------------------
  {
    pattern: /existe\s+mais\s+uma\s+pessoa\s+com\s+este\s+cnpj/i,
    codigo: "PESSOA_DUPLICADA",
    titulo: "CNPJ do fornecedor está duplicado no ExternalErp",
    mensagem:
      "O CNPJ desse fornecedor está cadastrado duas vezes na aba 'Pessoa' do ExternalErp. O sistema não sabe qual cadastro usar.",
    acao:
      "Peça pro time fiscal entrar no ExternalErp, localizar os dois cadastros duplicados e consolidar (manter um só). Depois disso, reenvie a nota.",
    severidade: "blocker",
  },

  // ---------------------------------------------------------------------------
  // Empresa (Acme) não cadastrada — erro comum em HML e se enviar CNPJ errado
  // ---------------------------------------------------------------------------
  {
    pattern: /n[ãa]o\s+existe\s+empresa\s+cadastrada\s+com\s+o\s+cnpj/i,
    codigo: "EMPRESA_NAO_CADASTRADA",
    titulo: "CNPJ da empresa não reconhecido pelo ExternalErp",
    mensagem:
      "O ExternalErp não encontrou a empresa Acme cadastrada com esse CNPJ. Isso geralmente é erro de formato (faltando máscara) ou ambiente errado (HML vs produção).",
    acao:
      "Confira o valor de ERP_EMPRESA_CNPJ no .env. Em produção, o formato costuma ser sem máscara (12345678000190); em HML, com máscara (12.345.678/0001-90).",
    severidade: "error",
  },

  // ---------------------------------------------------------------------------
  // Usuário sem permissão
  // ---------------------------------------------------------------------------
  {
    pattern: [
      /usu[áa]rio\s+n[ãa]o\s+est[áa]\s+autorizado/i,
      /sem\s+permiss[ãa]o/i,
    ],
    codigo: "SEM_PERMISSAO",
    titulo: "Usuário da integração sem permissão",
    mensagem:
      "A credencial OAuth2 que estamos usando não tem permissão pra executar essa ação no ExternalErp.",
    acao:
      "Peça pro admin ExternalErp revisar as permissões do usuário api.financial (ou equivalente configurado em ERP_USERNAME).",
    severidade: "blocker",
  },

  // ---------------------------------------------------------------------------
  // Erro de integração no tanque do ExternalErp (CodigoRetorno=4)
  // ---------------------------------------------------------------------------
  {
    pattern: /erro\s+ao\s+integrar\s+o\s+documento/i,
    codigo: "ERRO_INTEGRACAO",
    titulo: "Erro ao integrar documento no ExternalErp",
    mensagem:
      "O ExternalErp recebeu o documento mas falhou ao processá-lo internamente. A causa costuma aparecer em mensagens adicionais da resposta.",
    acao:
      "Veja o detalhe completo da resposta no histórico da nota. Se a mensagem mencionar 'conta financeira', 'centro de custo' ou 'operação', pode ser cadastro faltando no ExternalErp. Se for algo mais genérico, tente reenviar — pode ser transitório.",
    severidade: "error",
  },

  // ---------------------------------------------------------------------------
  // Parcela suspensa (bloqueada por validação fiscal do ExternalErp)
  // ---------------------------------------------------------------------------
  {
    pattern: [
      /parcela\s+suspensa/i,
      /documento\s+suspenso/i,
      /aguardando\s+desbloqueio/i,
    ],
    codigo: "PARCELA_SUSPENSA",
    titulo: "Parcela bloqueada no ExternalErp",
    mensagem:
      "O ExternalErp colocou a nota em quarentena por alguma validação fiscal (comumente falta do R-4000 em notas de retenção, ou divergência de alíquota).",
    acao:
      "Use o botão 'Desbloquear parcelas' no painel de admin (se você é admin), ou use the manual unlock procedure no ExternalErp.",
    severidade: "warn",
  },

  // ---------------------------------------------------------------------------
  // Divergência de valor (ExternalErp recalculou diferente do que mandamos)
  // ---------------------------------------------------------------------------
  {
    pattern: [
      /diverg[êe]ncia\s+de\s+valor/i,
      /valor\s+n[ãa]o\s+confere/i,
      /valor\s+da\s+parcela\s+diferente/i,
    ],
    codigo: "DIVERGENCIA_VALOR",
    titulo: "ExternalErp recalculou o valor diferente",
    mensagem:
      "O valor líquido calculado pelo ExternalErp não bateu com o que enviamos. Pode ser arredondamento de alíquota ou imposto adicional que não sabíamos.",
    acao:
      "Compare o detalhe fiscal enviado com o retornado pelo ExternalErp. Se a diferença for R$ 0,01, é arredondamento de alíquota (ver ERP_ROUNDING_MODE no .env).",
    severidade: "warn",
  },

  // ---------------------------------------------------------------------------
  // Duplicado no ExternalErp (nota já integrada antes)
  // ---------------------------------------------------------------------------
  {
    pattern: [
      /documento\s+j[áa]\s+existe/i,
      /j[áa]\s+foi\s+integrado/i,
      /n[úu]mero\s+j[áa]\s+cadastrado/i,
    ],
    codigo: "DUPLICADO",
    titulo: "Nota já existe no ExternalErp",
    mensagem:
      "Esse número de nota + série + CNPJ da empresa já foi integrado antes. O ExternalErp não aceita duplicatas.",
    acao:
      "Se foi envio acidental duplo, pode ignorar — a nota original está lá. Se você precisa alterar algo, use a tela de edição (PATCH AlteracaoDocumento, não reenviar).",
    severidade: "info",
  },

  // ---------------------------------------------------------------------------
  // Código de receita inválido / não configurado
  // ---------------------------------------------------------------------------
  {
    pattern: [
      /c[óo]digo\s+de\s+receita\s+inv[áa]lido/i,
      /c[óo]digo\s+de\s+receita\s+n[ãa]o\s+cadastrado/i,
    ],
    codigo: "RECEITA_INVALIDA",
    titulo: "Código de receita não reconhecido",
    mensagem:
      "O CodigoReceita enviado (ex: 1708 pra IRRF, 5952 pra PIS/COFINS/CSLL) não está cadastrado ou está inválido no ExternalErp.",
    acao:
      "Revise o mapa CODIGO_RECEITA_POR_IMPOSTO em lib/externalErp/payload.js. Confirm with the ERP team quais códigos o ExternalErp aceita pra cada imposto.",
    severidade: "error",
  },

  // ---------------------------------------------------------------------------
  // Fallback genérico pra erros com CodigoRetorno não-zero sem padrão conhecido
  // (usado só se nenhum outro pattern bater)
  // ---------------------------------------------------------------------------
];

/**
 * Detecta padrões conhecidos na resposta do ExternalErp.
 *
 * @param {Object} respostaExternalErp - o body retornado pelo ExternalErp. Pode ser
 *   a resposta crua ({ CodigoRetorno, Mensagem, ... }) ou um objeto que
 *   tenha a propriedade `mensagem` como string.
 * @returns {Object|null} objeto com { codigo, titulo, mensagem, acao, severidade }
 *   ou null se não houver match.
 */
function traduzirErroExternalErp(respostaExternalErp) {
  if (!respostaExternalErp) return null;

  // Tenta extrair a string da mensagem de vários shapes possíveis
  let texto = "";
  if (typeof respostaExternalErp === "string") {
    texto = respostaExternalErp;
  } else if (typeof respostaExternalErp === "object") {
    texto =
      respostaExternalErp.Mensagem ||
      respostaExternalErp.mensagem ||
      respostaExternalErp.message ||
      respostaExternalErp.error ||
      respostaExternalErp.detalhe ||
      "";

    // Alguns erros vêm aninhados em ObjetoIntegrado.Parcelas[].Mensagem
    if (!texto && respostaExternalErp.ObjetoIntegrado) {
      const parcelas = respostaExternalErp.ObjetoIntegrado.ParcelasFinanceiras || [];
      for (const p of parcelas) {
        if (p.Mensagem) {
          texto = p.Mensagem;
          break;
        }
      }
    }
  }

  if (!texto || typeof texto !== "string") return null;

  for (const entry of DICIONARIO) {
    const patterns = Array.isArray(entry.pattern) ? entry.pattern : [entry.pattern];
    for (const p of patterns) {
      if (p.test(texto)) {
        return {
          codigo: entry.codigo,
          titulo: entry.titulo,
          mensagem: entry.mensagem,
          acao: entry.acao,
          severidade: entry.severidade,
          mensagemOriginal: texto, // preservada pra debug
        };
      }
    }
  }

  return null;
}

/**
 * Lista todos os códigos conhecidos pelo dicionário. Útil pra telas de admin
 * que listam que erros sabemos tratar.
 */
function listarCodigos() {
  return DICIONARIO.map((e) => ({
    codigo: e.codigo,
    titulo: e.titulo,
    severidade: e.severidade,
  }));
}

module.exports = {
  traduzirErroExternalErp,
  listarCodigos,
  // exportado pra testes
  _DICIONARIO: DICIONARIO,
};
