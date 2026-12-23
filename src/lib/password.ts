import {
  randomBytes,
  scrypt,
  timingSafeEqual,
  type ScryptOptions,
} from "node:crypto";

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

// Custo recomendado pela OWASP para scrypt com 64 MB de memória por cálculo.
const COST = { N: 2 ** 16, r: 8, p: 2 };
const KEY_BYTES = 32;

/** O mesmo texto pode chegar em formas Unicode diferentes em cada sistema. */
const normalize = (password: string) => password.normalize("NFC");

export function passwordError(password: string): string | undefined {
  const { length } = [...normalize(password)];
  if (length < PASSWORD_MIN || length > PASSWORD_MAX) {
    return `A senha precisa ter de ${PASSWORD_MIN} a ${PASSWORD_MAX} caracteres.`;
  }
}

function derive(
  password: string,
  salt: Buffer,
  { N, r, p }: Required<Pick<ScryptOptions, "N" | "r" | "p">>,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const options = { N, r, p, maxmem: 256 * N * r };
    scrypt(normalize(password), salt, KEY_BYTES, options, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

/** O custo e o salt ficam no texto, então podem mudar sem perder a senha. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, COST);
  const { N, r, p } = COST;
  return ["scrypt", N, r, p, salt.toString("hex"), key.toString("hex")].join("$");
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  // Uma senha fora do limite nunca foi aceita, e não vale o cálculo.
  if (passwordError(password)) return false;
  const [, N, r, p, salt = "", key = ""] = stored.split("$");
  const expected = Buffer.from(key, "hex");
  const actual = await derive(password, Buffer.from(salt, "hex"), {
    N: Number(N),
    r: Number(r),
    p: Number(p),
  });
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
