import { Shell } from "../../../components/shell";
import { Workspace } from "../../../components/workspace";
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ sessionId: string }>;
  searchParams: Promise<{ review?: string | string[] }>;
}) {
  const { sessionId } = await params;
  const { review } = await searchParams;
  return (
    <Shell>
      <Workspace
        key={sessionId}
        id={sessionId}
        initialReview={
          typeof review === "string" && /^[a-f0-9-]{36}$/.test(review)
            ? review
            : undefined
        }
      />
    </Shell>
  );
}
