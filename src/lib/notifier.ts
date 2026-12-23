import {
  postAlert,
  readAlertConfig,
  type Alert,
  type AlertConfig,
} from "./alerts";
import { claimAlerts, countOldAlerts, deleteOldAlerts } from "./db";
import { describeFailure, logNotice } from "./failure";

const TICK_MS = 1_000;

type Send = (url: string, alert: Alert) => Promise<boolean>;

/**
 * Envia os avisos da fila do banco, separado das verificações. Cada serviço tem
 * no máximo um envio por vez, então a ordem dos avisos dele é mantida e um
 * destino lento não segura os avisos dos outros serviços.
 *
 * Só envia os avisos da própria execução do app, identificada por run. Os que
 * outra deixou pendentes nunca saem, mesmo que não seja possível apagá-los.
 */
export class Notifier {
  private timer: NodeJS.Timeout | undefined;
  private readonly sending = new Set<number>();
  private delivered: string[] = [];
  /** Avisos de outra execução. Indefinido até conseguir ler o banco. */
  private old: number | undefined;
  private failing = false;

  constructor(
    private readonly run: string,
    private readonly config: AlertConfig = readAlertConfig(),
    private readonly send: Send = postAlert,
  ) {}

  start(): void {
    if (this.config.state === "invalid") {
      logNotice(
        "ALERT_WEBHOOK_URL é inválida. Os avisos não serão enviados. Use uma URL completa, http ou https, sem usuário nem senha.",
      );
    }
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
    this.tick();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private tick(): void {
    if (this.old !== 0) this.discardOld();
    if (this.config.state === "on") this.sendDue(this.config.url);
    else if (this.old === 0) this.stop();
  }

  /** Informa uma vez os avisos descartados e tenta apagá-los até conseguir. */
  private discardOld(): void {
    try {
      if (this.old === undefined) {
        this.old = countOldAlerts(this.run);
        if (this.old > 0) {
          logNotice(
            `Avisos pendentes descartados porque o app reiniciou: ${this.old}.`,
          );
        }
      }
      if (this.old > 0) deleteOldAlerts(this.run);
      this.old = 0;
    } catch {
      // O agendador já registra a falha do banco.
    }
  }

  private sendDue(url: string): void {
    try {
      const { due, abandoned } = claimAlerts(
        this.run,
        Date.now(),
        this.delivered,
        this.sending,
      );
      this.delivered = [];
      this.failing = false;
      for (const serviceId of abandoned) {
        logNotice(
          `Um aviso do serviço ${serviceId} foi abandonado depois de todas as tentativas de entrega.`,
        );
      }
      for (const alert of due) void this.deliver(url, alert);
    } catch (error) {
      // Registra só a primeira falha seguida, para não repetir a cada segundo.
      if (!this.failing) {
        describeFailure(error, "O envio de avisos está paralisado.");
      }
      this.failing = true;
    }
  }

  private async deliver(url: string, alert: Alert): Promise<void> {
    this.sending.add(alert.serviceId);
    const delivered = await this.send(url, alert).catch(() => false);
    this.sending.delete(alert.serviceId);
    if (!this.timer) return;
    // Se falhou, a próxima tentativa já está marcada no banco.
    if (delivered) this.delivered.push(alert.id);
    this.tick();
  }
}

const shared = globalThis as { homelabNotifier?: Notifier };

/** Mantém um único envio, mesmo quando o modo dev recarrega o código. */
export function startNotifier(run: string): void {
  shared.homelabNotifier?.stop();
  shared.homelabNotifier = new Notifier(run);
  shared.homelabNotifier.start();
}
