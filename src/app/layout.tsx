import type { Metadata } from "next";
import { headers } from "next/headers";
import { Assistant, Be_Vietnam_Pro } from "next/font/google";
import "./globals.css";
import SessionProvider from "@/features/session/SessionProvider";
import PushProvider from "@/features/push/PushProvider";
import { CSP_NONCE_HEADER } from "@/lib/security/headers";

const assistant = Assistant({
  variable: "--font-assistant",
  subsets: ["latin"],
  weight: ["400", "600", "700"],
  display: "swap",
});

const beVietnamPro = Be_Vietnam_Pro({
  variable: "--font-be-vietnam-pro",
  subsets: ["latin", "vietnamese"],
  weight: ["400", "600", "700"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "PawFlow — Đặt lịch chăm sóc thú cưng",
  description:
    "Nền tảng tìm kiếm cơ sở và đặt lịch dịch vụ chăm sóc thú cưng trực tuyến PawFlow.",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const nonce = (await headers()).get(CSP_NONCE_HEADER) ?? undefined;
  return (
    <html
      lang="vi"
      className={`${assistant.variable} ${beVietnamPro.variable} h-full antialiased`}
    >
      <head>
        {nonce ? <meta name="csp-nonce" content={nonce} /> : null}
      </head>
      <body className="min-h-full flex flex-col">
        <SessionProvider>
          <PushProvider>{children}</PushProvider>
        </SessionProvider>
      </body>
    </html>
  );
}
