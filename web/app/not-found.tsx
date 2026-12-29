// An address that isn't a page here.
import type { Metadata } from "next";
import Link from "next/link";
import { fontVars } from "@/app/fonts";
import TabBar from "@/components/v2/TabBar";
import { SITE_NAME } from "@/lib/site";
import "./(v2)/v2.css";

export const metadata: Metadata = { title: `Page not found · ${SITE_NAME}` };

export default function NotFound() {
  return (
    <div className={`v2 ${fontVars}`}>
      <main className="v-main" id="main">
        <header className="v-head">
          <p className="v-eyebrow">Page not found</p>
          <h1 className="v-title">There&apos;s nothing at this address</h1>
        </header>
        <div className="v-pad">
          <p>The link may be old or mistyped. Look for what you wanted here:</p>
          <div className="v-fail__acts">
            <Link href="/members" className="v-btn v-btn--gold">Find a member</Link>
            <Link href="/stocks" className="v-btn">Find a stock</Link>
            <Link href="/trades" className="v-btn">All trades</Link>
          </div>
        </div>
      </main>
      <TabBar />
    </div>
  );
}
