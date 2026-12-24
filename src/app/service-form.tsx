"use client";

import { useRouter } from "next/navigation";
import {
  useRef,
  useState,
  useTransition,
  type FormEvent,
  type HTMLAttributes,
} from "react";
import {
  FIELDS,
  validateService,
  type FieldErrors,
  type NewService,
} from "@/lib/service";
import { useSession } from "./session-watch";
import { SignInAgain } from "./sign-in-again";
import { useHydrated } from "./use-hydrated";

const SAVE_FAILED = "Não foi possível salvar o serviço. Tente novamente.";

type SaveResult =
  | { ok: true }
  | { ok: false; errors?: FieldErrors; message?: string; expired?: boolean };

async function save(input: object, id?: number): Promise<SaveResult> {
  try {
    const response = await fetch(id ? `/api/services/${id}` : "/api/services", {
      method: id ? "PUT" : "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (response.ok) return { ok: true };
    if (response.status === 401) return { ok: false, expired: true };
    const body = (await response.json()) as {
      errors?: FieldErrors;
      message?: string;
    };
    return { ok: false, ...body };
  } catch {
    return { ok: false, message: SAVE_FAILED };
  }
}

/** Cadastra um serviço ou, com editing, altera um que já existe. */
export function ServiceForm({
  editing,
}: {
  editing?: NewService & { id: number };
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const saving = useRef(false);
  // O cadastro que os campos mostravam ao abrir ou depois de salvar.
  const known = useRef<NewService | undefined>(editing);
  // Campos digitados durante o envio: ainda não foram enviados.
  const edited = useRef(new Set<string>());
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<string>();
  const { end } = useSession();
  const [expired, setExpired] = useState(false);
  const [saved, setSaved] = useState<"all" | "partly">();
  const [pending, startTransition] = useTransition();
  // Antes da hidratação, um envio recarregaria a página sem salvar.
  const ready = useHydrated();

  function focusField(name: string) {
    // Mudar o foco levaria para outro campo o que ainda está sendo digitado.
    if (edited.current.size > 0) return;
    const field = formRef.current?.elements.namedItem(name);
    if (field instanceof HTMLElement) field.focus();
  }

  function showErrors(found: FieldErrors) {
    setErrors(found);
    const first = FIELDS.find((field) => found[field]);
    if (first) focusField(first);
  }

  function clearSaved(form: HTMLFormElement) {
    for (const name of FIELDS) {
      const field = form.elements.namedItem(name);
      if (field instanceof HTMLInputElement && !edited.current.has(name)) {
        field.value = "";
      }
    }
  }

  function handleInput(event: FormEvent<HTMLFormElement>) {
    if (event.target instanceof HTMLInputElement) {
      edited.current.add(event.target.name);
      // Na edição, o aviso ficaria junto de valores que não foram salvos.
      if (editing) setSaved((now) => (now === "all" ? undefined : now));
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A ref bloqueia o segundo clique antes mesmo da próxima renderização.
    if (saving.current || pending) return;

    edited.current.clear();
    const form = event.currentTarget;
    const input = Object.fromEntries(new FormData(form));
    setFailure(undefined);
    setSaved(undefined);

    const checked = validateService(input);
    if (!checked.ok) {
      showErrors(checked.errors);
      return;
    }
    setErrors({});
    setExpired(false);

    saving.current = true;
    startTransition(async () => {
      const result = await save(
        editing ? { ...input, known: known.current } : input,
        editing?.id,
      );
      if (result.ok) known.current = checked.service;
      saving.current = false;
      if (!result.ok && result.expired) end();
      startTransition(() => {
        if (result.ok) {
          // Na edição, os campos continuam como estão.
          if (editing) {
            setSaved(edited.current.size > 0 ? "partly" : "all");
            return;
          }
          setSaved("all");
          clearSaved(form);
          focusField("name");
          router.refresh();
          return;
        }
        if (result.expired) setExpired(true);
        else if (result.errors) showErrors(result.errors);
        else setFailure(result.message ?? SAVE_FAILED);
      });
    });
  }

  return (
    <form ref={formRef} onSubmit={handleSubmit} onInput={handleInput} noValidate>
      <TextField
        name="name"
        label="Nome"
        initial={editing?.name}
        error={errors.name}
      />
      <TextField
        name="url"
        label="URL"
        inputMode="url"
        initial={editing?.url}
        error={errors.url}
      />
      <TextField
        name="interval"
        label="Intervalo de verificação (minutos)"
        inputMode="numeric"
        initial={editing?.intervalMinutes}
        error={errors.interval}
      />
      <button type="submit" disabled={!ready} aria-disabled={pending}>
        {pending ? "Salvando…" : "Salvar"}
      </button>
      {failure && (
        <p className="failure" role="alert">
          {failure}
        </p>
      )}
      {expired && (
        <SignInAgain>
          O serviço não foi salvo, porque a sua sessão terminou.
        </SignInAgain>
      )}
      <p role="status">
        {saved === "partly" &&
          "O que você digitou durante o envio ainda não foi salvo. Salve de novo."}
        {saved === "all" &&
          (editing ? "Alterações salvas." : "Serviço cadastrado.")}
      </p>
    </form>
  );
}

function TextField({
  name,
  label,
  error,
  initial,
  inputMode,
}: {
  name: string;
  label: string;
  error: string | undefined;
  initial?: string | number;
  inputMode?: HTMLAttributes<HTMLInputElement>["inputMode"];
}) {
  const errorId = `${name}-error`;
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <input
        id={name}
        name={name}
        type="text"
        inputMode={inputMode}
        defaultValue={initial}
        autoComplete="off"
        required
        aria-invalid={error !== undefined}
        aria-describedby={error ? errorId : undefined}
      />
      {error && (
        <p className="field-error" id={errorId}>
          {error}
        </p>
      )}
    </div>
  );
}
