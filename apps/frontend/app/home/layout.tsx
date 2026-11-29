import { QueryProvider } from "@/components/query-provider";

export default function HomeLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <QueryProvider>{children}</QueryProvider>;
}
