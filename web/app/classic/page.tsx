// The classic screens were removed in favor of the main app. Old bookmarks land on Today; everything they did is now
// there or on the You screen.
import { redirect } from "next/navigation";

export default function Classic() {
  redirect("/");
}
