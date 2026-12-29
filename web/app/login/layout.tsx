import { fontVars } from "@/app/fonts";
import "../(v2)/v2.css";
import "./login.css";

// The same look as the screens behind it, without the tab bar.
export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return <div className={`v2 ${fontVars}`}>{children}</div>;
}
