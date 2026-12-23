import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { RestoreGuard } from "./restore-guard";

export const metadata: Metadata = {
  title: "Central Homelab",
  description: "Status dos serviços de um homelab.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR">
      <body>
        <RestoreGuard />
        {children}
      </body>
    </html>
  );
}
