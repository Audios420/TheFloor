// Next mounts a template afresh on each navigation between v2 screens, so every page comes in with a short fade and
// a few pixels of rise (.v-enter in v2.css, about 0.2 s). Changing only the query (a filter on Trades) keeps it in place.
export default function V2Template({ children }: { children: React.ReactNode }) {
  return <div className="v-enter">{children}</div>;
}
