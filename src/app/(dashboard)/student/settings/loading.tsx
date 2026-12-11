import AccountLoading from "../account/loading";

/** Settings redirects to Account, so it waits with Account's skeleton rather than Home's. */
export default function Loading() {
  return <AccountLoading />;
}
