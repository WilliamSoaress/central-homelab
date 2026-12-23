import type { Field } from "@/lib/service";

export const VALID = {
  name: "Serviço Exemplo",
  url: "https://servico.example.test",
  interval: "5",
};

/** URL com exatamente length caracteres. Um emoji conta como um. */
function longUrl(length: number, end = "") {
  return "https://servico.example.test/".padEnd(length - [...end].length, "a") + end;
}

/** URLs no limite, que o formulário e o servidor devem aceitar. */
export const LONGEST_URLS = [
  { title: "URL com 2048 caracteres", url: longUrl(2048) },
  { title: "URL com 2048 caracteres e emoji", url: longUrl(2048, "🚀") },
];

/** Entradas que o formulário e o servidor devem recusar (critérios 6 e 7). */
export const INVALID_CASES: { title: string; field: Field; value: string }[] = [
  { title: "nome vazio", field: "name", value: "" },
  { title: "nome só com espaços", field: "name", value: "   " },
  { title: "nome com 81 caracteres", field: "name", value: "a".repeat(81) },
  { title: "URL vazia", field: "url", value: "" },
  { title: "URL relativa", field: "url", value: "servico" },
  { title: "URL sem barras", field: "url", value: "https:servico" },
  { title: "URL sem host", field: "url", value: "https://" },
  {
    title: "URL com espaço",
    field: "url",
    value: "https://servico.example.test/a b",
  },
  { title: "URL ftp", field: "url", value: "ftp://servico.example.test" },
  { title: "URL javascript", field: "url", value: "javascript:alert(1)" },
  {
    title: "URL com usuário e senha",
    field: "url",
    value: "https://usuario:senha@servico.example.test",
  },
  {
    title: "URL só com usuário",
    field: "url",
    value: "https://usuario@servico.example.test",
  },
  {
    title: "URL com 2049 caracteres",
    field: "url",
    value: longUrl(2049),
  },
  {
    title: "URL com 2049 caracteres e emoji",
    field: "url",
    value: longUrl(2049, "🚀"),
  },
  { title: "intervalo vazio", field: "interval", value: "" },
  { title: "intervalo 0", field: "interval", value: "0" },
  { title: "intervalo 1441", field: "interval", value: "1441" },
  { title: "intervalo 1.5", field: "interval", value: "1.5" },
  { title: "intervalo abc", field: "interval", value: "abc" },
  { title: "intervalo negativo", field: "interval", value: "-1" },
  { title: "intervalo em notação científica", field: "interval", value: "1e3" },
];
