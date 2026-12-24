import { readAlertConfig } from "./alerts";
import { checkUrl } from "./check";
import {
  CONFIRM_MS,
  discardPendingFailures,
  listDueServices,
  saveChecks,
  type CheckResult,
} from "./db";
import { describeFailure, logNotice } from "./failure";
import type { Status } from "./service";

const TICK_MS = 1_000;

type DueService = ReturnType<typeof listDueServices>[number];

/**
 * Verifica os serviços vencidos. O horário de cada um vem do banco, então
 * reiniciar o app não perde nem antecipa verificações. Só uma falha que ainda
 * não foi confirmada é esquecida, e o serviço é verificado de novo.
 */
export class Scheduler {
  private timer: NodeJS.Timeout | undefined;
  private unsaved: CheckResult[] = [];
  private failing = false;
  private discardedPending = false;

  /** alertRun identifica a execução que gera os avisos, ou é nulo sem eles. */
  constructor(
    private readonly check: (url: string) => Promise<Status> = checkUrl,
    private readonly alertRun: string | null = null,
    /** Serviços com uma verificação em andamento. */
    private readonly running = new Set<number>(),
  ) {}

  start(): void {
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
    this.tick();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private tick(): void {
    try {
      if (!this.discardedPending) {
        discardPendingFailures();
        this.discardedPending = true;
      }
      // Grava antes de procurar vencidos. Se o banco falhar, o resultado fica
      // guardado para a próxima tentativa e nenhuma requisição nova é feita.
      if (this.unsaved.length > 0) {
        const discarded = saveChecks(this.unsaved, this.alertRun);
        this.unsaved = [];
        if (discarded > 0) {
          logNotice(
            `Avisos antigos descartados porque a fila de um serviço encheu: ${discarded}.`,
          );
        }
      }
      for (const service of listDueServices(Date.now())) {
        if (!this.running.has(service.id)) void this.run(service);
      }
      this.failing = false;
    } catch (error) {
      // Registra só a primeira falha seguida, para não repetir a cada segundo.
      if (!this.failing) {
        describeFailure(error, "As verificações estão paralisadas.");
      }
      this.failing = true;
    }
  }

  private async run({ id, url, urlEdits }: DueService): Promise<void> {
    this.running.add(id);
    const checkedAt = Date.now();
    const status = await this.check(url).catch((): Status => "down");
    this.running.delete(id);
    if (!this.timer) return;
    // Conta do fim da verificação, que pode levar 10 segundos para falhar.
    const confirmAt = Date.now() + CONFIRM_MS;
    this.unsaved.push({ serviceId: id, status, checkedAt, urlEdits, confirmAt });
    this.tick();
  }
}

const shared = globalThis as {
  homelabScheduler?: Scheduler;
  homelabRunning?: Set<number>;
};

/**
 * Mantém um único agendador, mesmo quando o modo dev recarrega o código. O novo
 * espera as verificações que o anterior deixou em andamento.
 */
export function startScheduler(run: string): void {
  shared.homelabScheduler?.stop();
  shared.homelabScheduler = new Scheduler(
    checkUrl,
    readAlertConfig().state === "on" ? run : null,
    (shared.homelabRunning ??= new Set()),
  );
  shared.homelabScheduler.start();
}
