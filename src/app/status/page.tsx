import type { Metadata } from "next";
import { loadPublicStatus } from "@/lib/load-public-status";
import { StatusBoard } from "./status-board";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Status dos serviços" };

/** Abre sem login. Só pode receber dados de loadPublicStatus. */
export default function StatusPage() {
  return (
    <main>
      <h1>Status dos serviços</h1>
      <StatusBoard initial={loadPublicStatus()} />
    </main>
  );
}
