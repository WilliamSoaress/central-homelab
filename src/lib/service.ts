import type { Reading } from "./reading";

export const NAME_MAX = 80;
export const URL_MAX = 2048;
export const INTERVAL_MIN = 1;
export const INTERVAL_MAX = 1440;

export type NewService = {
  name: string;
  url: string;
  intervalMinutes: number;
};

/** Resultado de uma verificação: no ar, lento ou fora do ar. */
export type Status = "up" | "slow" | "down";

/** checkedAt é o início da verificação, em milissegundos desde 1970. */
export type Check = { status: Status; checkedAt: number };

/** lastCheck é nulo enquanto nenhuma verificação foi concluída. */
export type Service = NewService & { id: number; lastCheck: Check | null };

/** Tempo monitorado e, dentro dele, tempo fora do ar, em milissegundos. */
export type Availability = { monitoredMs: number; downMs: number };

/**
 * Último resultado e disponibilidade nos últimos 7 e 30 dias. O resultado é nulo
 * depois de uma troca de URL, até a próxima verificação. Em confirming, a última
 * verificação falhou e a seguinte vai dizer se o serviço está fora do ar.
 */
export type ServiceStatus = (
  | Check
  | { status: "confirming"; checkedAt: number }
  | { status: null; checkedAt: null }
) & {
  week: Availability;
  month: Availability;
};

/** Por id. Serviços sem histórico não aparecem. */
export type Statuses = Record<number, ServiceStatus>;

/** Últimos resultados e disponibilidade, com a ordem da leitura. */
export type LastChecks = { reading: Reading; checks: Statuses };

/** Dados da página de status, que abre sem login. */
export type PublicStatus = {
  reading: Reading;
  services: { name: string; status: ServiceStatus | null }[];
};

/**
 * endedAt é nulo enquanto a queda está em andamento. hasGap indica que houve
 * tempo sem dados durante a queda, então o fim real pode ter sido antes.
 */
export type Outage = {
  startedAt: number;
  endedAt: number | null;
  hasGap: boolean;
};

/** Quedas dos últimos 30 dias: as mais recentes e o total do período. */
export type ServiceHistory = {
  reading: Reading;
  name: string;
  url: string;
  status: ServiceStatus | null;
  outages: Outage[];
  totalOutages: number;
  now: number;
};

/** Nulo se o texto do endereço não é um id possível. */
export function parseId(text: string): number | null {
  const id = Number(text);
  return /^[1-9]\d*$/.test(text) && Number.isSafeInteger(id) ? id : null;
}

/**
 * Lê, em known, o cadastro que a pessoa estava vendo ao pedir a mudança. Nulo se
 * o pedido não informa.
 */
export function parseKnown(input: unknown): NewService | null {
  const { known } = Object(input) as { known?: unknown };
  const { name, url, intervalMinutes } = Object(known) as Record<
    keyof NewService,
    unknown
  >;
  return typeof name === "string" &&
    typeof url === "string" &&
    typeof intervalMinutes === "number"
    ? { name, url, intervalMinutes }
    : null;
}

export const FIELDS = ["name", "url", "interval"] as const;
export type Field = (typeof FIELDS)[number];
export type FieldErrors = Partial<Record<Field, string>>;

export type ValidationResult =
  | { ok: true; service: NewService }
  | { ok: false; errors: FieldErrors };

function toText(value: unknown): string {
  if (typeof value === "number") return String(value);
  return typeof value === "string" ? value.trim() : "";
}

/** Conta caracteres Unicode, para que um emoji simples valha 1 e não 2. */
function countCharacters(text: string): number {
  return [...text].length;
}

function nameError(name: string): string | undefined {
  if (name === "") return "Informe o nome do serviço.";
  if (countCharacters(name) > NAME_MAX) {
    return `Use no máximo ${NAME_MAX} caracteres no nome.`;
  }
}

/** O construtor URL corrige entradas como "https:servico"; aqui elas são recusadas. */
export function parseHttpUrl(url: string): URL | null {
  const valid = /^https?:\/\/\S+$/i.test(url) && URL.canParse(url);
  return valid ? new URL(url) : null;
}

function urlError(url: string): string | undefined {
  if (url === "") return "Informe a URL do serviço.";
  if (countCharacters(url) > URL_MAX) {
    return `Use no máximo ${URL_MAX} caracteres na URL.`;
  }
  const parsed = parseHttpUrl(url);
  if (!parsed) {
    return "Informe uma URL completa, começando com http:// ou https://.";
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return "Remova o usuário e a senha da URL.";
  }
}

function intervalError(interval: string): string | undefined {
  if (interval === "") return "Informe o intervalo de verificação.";
  const minutes = Number(interval);
  if (
    !/^\d+$/.test(interval) ||
    minutes < INTERVAL_MIN ||
    minutes > INTERVAL_MAX
  ) {
    return `Informe um número inteiro de ${INTERVAL_MIN} a ${INTERVAL_MAX} minutos.`;
  }
}

/** Regras do cadastro, usadas pelo formulário e pelo servidor. */
export function validateService(input: unknown): ValidationResult {
  const data = (
    typeof input === "object" && input !== null ? input : {}
  ) as Partial<Record<Field, unknown>>;
  const name = toText(data.name);
  const url = toText(data.url);
  const interval = toText(data.interval);

  const errors: FieldErrors = {};
  const found = {
    name: nameError(name),
    url: urlError(url),
    interval: intervalError(interval),
  };
  for (const field of FIELDS) {
    if (found[field]) errors[field] = found[field];
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, service: { name, url, intervalMinutes: Number(interval) } };
}
