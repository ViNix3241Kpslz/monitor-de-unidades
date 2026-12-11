/* ============================================================
   Base de unidades de Caieiras/SP — nomes e categorias
   ------------------------------------------------------------
   As unidades são carregadas SEM IP — este arquivo guarda apenas
   nome, categoria e observação. Os IPs são cadastrados pelo admin
   em “Unidades e IPs” e ficam no banco.

   Versão pública: endereço e telefone foram removidos para não
   publicar contatos das unidades. O administrador pode preencher
   os contatos no painel (ou importar uma planilha).

   Este arquivo é lido pelo painel web e pelo script de seed do
   banco SQLite (servidor/manutencao.js).
   ============================================================ */
(function (root, factory) {
  const data = factory();
  if (typeof module === 'object' && module.exports) module.exports = data;
  if (root) root.CAIEIRAS_BASE = data;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  return [
    /* UBS */
    { name: "UBS Jardim Marcelino", category: "ubs", address: "", phone: "", note: "" },
    { name: "UBS Vila Nova Era", category: "ubs", address: "", phone: "", note: "" },
    { name: "UBS Vila dos Pinheiros", category: "ubs", address: "", phone: "", note: "" },
    { name: "UBS Vila Miraval", category: "ubs", address: "", phone: "", note: "" },
    { name: "UBS Jardim Morro Grande", category: "ubs", address: "", phone: "", note: "" },
    { name: "UBS Calcárea", category: "ubs", address: "", phone: "", note: "" },
    { name: "UBS Sítio Aparecida", category: "ubs", address: "", phone: "", note: "" },
    { name: "UBS Jardim Vitória", category: "ubs", address: "", phone: "", note: "" },
    { name: "UBS Vila Rosina", category: "ubs", address: "", phone: "", note: "Na planilha original consta como “UBS Rosina 2”." },
    { name: "UBS Jardim dos Eucaliptos", category: "ubs", address: "", phone: "", note: "Posto de Saúde Jardim dos Eucaliptos" },
    { name: "UBS Santa Inês", category: "ubs", address: "", phone: "", note: "" },
    { name: "Policlínica Vera Tereza", category: "ubs", address: "", phone: "", note: "Também cadastrada como UBS Vera Tereza" },
    { name: "Policlínica Laranjeiras", category: "ubs", address: "", phone: "", note: "Pronto Atendimento de Laranjeiras no mesmo endereço" },
    { name: "UPA Central / Pronto Socorro", category: "ubs", address: "", phone: "", note: "" },
    { name: "CAPS II Adulto e Infantojuvenil", category: "ubs", address: "", phone: "", note: "" },
    { name: "CIAS — Centro Integrado de Atenção à Saúde", category: "ubs", address: "", phone: "", note: "" },
    { name: "Fisioterapia", category: "ubs", address: "", phone: "", note: "Serviço municipal de fisioterapia (atendimentos nas UBS Laranjeiras e Nova Era e no Centro de Reabilitação Benedito Soares). Unidade deste IP ainda não confirmada." },
    { name: "VISA — Vigilância Sanitária", category: "ubs", address: "", phone: "", note: "" },
    { name: "Zoonoses / UBS Veterinária", category: "ubs", address: "", phone: "", note: "Centro de Zoonoses e UBS Veterinária “Francisco Assis de Araújo”" },
    { name: "SAD — Serviço de Atenção Domiciliar", category: "ubs", address: "", phone: "", note: "" },
    { name: "Secretaria Municipal de Saúde", category: "ubs", address: "", phone: "", note: "Secretaria de Saúde" },
    /* Social */
    { name: "CRAS Centro / Jardim Esperança", category: "social", address: "", phone: "", note: "Compartilha o IP com a UPA Central." },
    { name: "CRAS Portal das Laranjeiras", category: "social", address: "", phone: "", note: "Também referenciado como CRAS Laranjeiras" },
    { name: "CRAS Pinheiros", category: "social", address: "", phone: "", note: "" },
    { name: "CREAS", category: "social", address: "", phone: "", note: "" },
    { name: "Conselho Tutelar", category: "social", address: "", phone: "", note: "" },
    { name: "Fundo Social de Solidariedade", category: "social", address: "", phone: "", note: "" },
    { name: "CCI — Centro de Convivência do Idoso", category: "social", address: "", phone: "", note: "" },
    { name: "CDI — Centro de Convivência da Pessoa com Deficiência", category: "social", address: "", phone: "", note: "" },
    { name: "Residência Terapêutica", category: "social", address: "", phone: "", note: "Telefone da unidade ainda não confirmado." },
    { name: "Abrigo", category: "social", address: "", phone: "", note: "Unidade de acolhimento — endereço e telefone não divulgados." },
    { name: "Almoxarifado Desenvolvimento Social", category: "social", address: "", phone: "", note: "Almoxarifado da Secretaria de Desenvolvimento Social — contato ainda não confirmado." },
    /* Escolas */
    { name: "NEC Centro / EMEF Manoel Hurtado", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Antônio Molinari", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Aurora Rodrigues", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Carlos Bayerlein", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Gino Dártora", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Joaquim Osório", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Lourides Del Porto", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Luciana Pedroni", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Luiz Zovaro", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Nayara Rodrigues", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Marina Vieira", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Nahyr Mendes", category: "escolas", address: "", phone: "", note: "" },
    { name: "NEC Vila Rosina / EMEMI Henrique Degasperi", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Alcides Agustinelli", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Alessandro Rangel", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Alfeu de Marco", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Ana Pinheiro", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Antônio Furlaneto", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Antônio Manoel Monteiro", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Climeni Toygo", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Roberto Schiavo", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Ezolinda (CEFAP)", category: "escolas", address: "", phone: "", note: "Também abriga o NEC Vitória" },
    { name: "EMEF Fernanda Soares", category: "escolas", address: "", phone: "", note: "Na planilha original consta como “Fernando Soares”." },
    { name: "EMEF Geraldo Malta", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Ida Staboli", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Ingrid Burgos", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Irmã Elza", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Luiz Gonzaga Dártora", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Luzia Pezenti", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEMI Maria Gazzola Dártora", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Nair Milano", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Rosalina Toso", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Tia Ilse", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Victório Schiemanoff", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Vovó Arminda", category: "escolas", address: "", phone: "", note: "" },
    { name: "EMEF Zilton Bicudo", category: "escolas", address: "", phone: "", note: "" },
    /* Sistemas */
    { name: "Segurança Pública / CCO", category: "sistemas", address: "", phone: "", note: "Segurança Municipal, GCM e CCO no mesmo prédio" },
    { name: "Paço Municipal", category: "sistemas", address: "", phone: "", note: "" },
    { name: "Subprefeitura de Laranjeiras", category: "sistemas", address: "", phone: "", note: "" },
    { name: "Patrimônio", category: "sistemas", address: "", phone: "", note: "Setor de Patrimônio da Secretaria de Educação" },
    { name: "Almoxarifado Central", category: "sistemas", address: "", phone: "", note: "" },
    { name: "Velório Municipal", category: "sistemas", address: "", phone: "", note: "" },
    { name: "Secretaria de Obras", category: "sistemas", address: "", phone: "", note: "" },
    { name: "Oficina Municipal", category: "sistemas", address: "", phone: "", note: "Oficina Municipal — endereço e telefone ainda não confirmados." },
    { name: "Almoxarifado Assis Crema", category: "sistemas", address: "", phone: "", note: "Almoxarifado Assis Crema — endereço e telefone ainda não confirmados." },
    { name: "Cemitério Morro Grande", category: "sistemas", address: "", phone: "", note: "" },
    { name: "CECIN — Centro Educacional e Cultural Izaura Neves", category: "sistemas", address: "", phone: "", note: "" },
    { name: "Teatro Municipal — TEMUCA", category: "sistemas", address: "", phone: "", note: "Teatro Municipal “Maestro Sérgio Valbusa”" },
    { name: "Defesa Civil", category: "sistemas", address: "", phone: "", note: "" },
    { name: "Demutran — Trânsito", category: "sistemas", address: "", phone: "", note: "" },
    { name: "GCM — Guarda Civil Municipal", category: "sistemas", address: "", phone: "", note: "Comando da GCM" },
    { name: "Secretaria de Esportes e Juventude", category: "sistemas", address: "", phone: "", note: "" },
    { name: "NCFP Mário Meneguini", category: "sistemas", address: "", phone: "", note: "Núcleo de Conservação e Fomento à Paisagem" },
    { name: "Velódromo Municipal", category: "sistemas", address: "", phone: "", note: "Velódromo “Agenor Moraes da Silva — Zague”" },
    { name: "Abrigo (Parques e Praças)", category: "sistemas", address: "", phone: "", note: "Unidade de apoio de Parques e Praças — endereço e telefone ainda não confirmados." },
    { name: "CEU das Artes", category: "sistemas", address: "", phone: "", note: "Centro de Artes e Esportes Unificados “Pastor José Silva”" },
    { name: "Secretaria de Educação", category: "sistemas", address: "", phone: "", note: "“Educa”" },
    { name: "Ginásio do Portal", category: "sistemas", address: "", phone: "", note: "Ginásio Poliesportivo do Portal (Ernesto Diogo Faria)" },
    { name: "Ginásio São João", category: "sistemas", address: "", phone: "", note: "Ginásio de Esportes “Pedro Borsari” — telefone ainda não confirmado." },
    { name: "Ginásio João Odoni", category: "sistemas", address: "", phone: "", note: "" },
    { name: "Memorial Histórico e Cultural", category: "sistemas", address: "", phone: "", note: "Memorial “Maquinaia Orlando Loppes”, ao lado da Câmara Municipal" },
  ];
});
