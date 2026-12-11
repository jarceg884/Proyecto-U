import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
import { MyUsagePage } from "./my-usage-page";

export const metadata: Metadata = {
  title: "My usage",
};

export default function Page() {
  return (
    <>
      <PageHeader
        title="My usage"
        description="Your AI Credits as a percentage of each limit you have, with when it resets."
      />
      <MyUsagePage />
    </>
  );
}
