import type { BlogPostPublic } from "@gemtrade/contracts";
import { useCallback, useState } from "react";
import { messageForError } from "../../auth/error-messages";
import { useMe } from "../../auth/use-me";
import { ReportButton } from "./ReportButton";
import { SignInLink } from "./SignInLink";
import { useSetLike, useViewerState } from "./use-community";

const BUTTON = "rounded border px-3 py-1.5 text-sm font-semibold hover:bg-accent disabled:opacity-50";
const COPIED = "Đã sao chép link.";
const COPY_FAILED = "Trình duyệt không cho sao chép; hãy chép link trên thanh địa chỉ.";

/** Plain share URLs: no third-party script or pixel runs on the page. */
function shareTargets(url: string, title: string) {
  const link = encodeURIComponent(url);
  const text = encodeURIComponent(title);
  return [
    { name: "Facebook", href: `https://www.facebook.com/sharer/sharer.php?u=${link}` },
    { name: "X", href: `https://x.com/intent/post?url=${link}&text=${text}` },
    { name: "Telegram", href: `https://t.me/share/url?url=${link}&text=${text}` },
  ];
}

function ShareLinks({ slug, title }: { readonly slug: string; readonly title: string }) {
  const [notice, setNotice] = useState<string | null>(null);
  const url = `${window.location.origin}/blog/${slug}`;
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(url);
      setNotice(COPIED);
    } catch {
      setNotice(COPY_FAILED);
    }
  }, [url]);
  const handleCopy = useCallback(() => void copy(), [copy]);
  return (
    <>
      <button type="button" onClick={handleCopy} className={BUTTON}>Sao chép link</button>
      {shareTargets(url, title).map(({ name, href }) => (
        <a key={name} href={href} target="_blank" rel="noopener noreferrer" aria-label={`Chia sẻ lên ${name}`} className="text-sm text-primary hover:underline">
          {name}
        </a>
      ))}
      {notice && <span role="status" className="text-sm text-muted-foreground">{notice}</span>}
    </>
  );
}

function LikeButton({ slug, publicCount }: { readonly slug: string; readonly publicCount: number }) {
  const { me } = useMe();
  const viewer = useViewerState(slug);
  const setLike = useSetLike(slug);
  const liked = viewer.data?.liked ?? false;
  const count = String(viewer.data?.likeCount ?? publicCount);
  const { mutate } = setLike;
  const handleClick = useCallback(() => mutate(!liked), [liked, mutate]);
  if (me === null) return <SignInLink className={BUTTON}>{`Thích (${count})`}</SignInLink>;
  if (viewer.data?.isAuthor === true) return <span className="text-sm text-muted-foreground">{`${count} lượt thích`}</span>;
  return (
    <>
      <button
        type="button"
        aria-pressed={liked}
        disabled={setLike.isPending}
        onClick={handleClick}
        className={`${BUTTON} ${liked ? "bg-primary text-primary-foreground hover:bg-primary/90" : ""}`}
      >
        {liked ? `Đã thích (${count})` : `Thích (${count})`}
      </button>
      {setLike.error && <span role="alert" className="text-sm text-destructive">{messageForError(setLike.error)}</span>}
    </>
  );
}

/** Like (BR-209), share and report (BR-211) under a community post. */
export function PostActions({ post }: { readonly post: Pick<BlogPostPublic, "id" | "slug" | "title" | "likeCount"> }) {
  const { me } = useMe();
  return (
    <div className="flex flex-wrap items-center gap-3 border-y py-3">
      <LikeButton slug={post.slug} publicCount={post.likeCount} />
      <ShareLinks slug={post.slug} title={post.title} />
      <span className="ml-auto text-sm">
        <ReportButton target="post" id={post.id} isSignedIn={me !== null} />
      </span>
    </div>
  );
}
