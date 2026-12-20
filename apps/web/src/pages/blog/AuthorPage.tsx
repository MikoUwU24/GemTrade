import { Link } from "@tanstack/react-router";
import { messageForError } from "../../auth/error-messages";
import { BlogFeed } from "./BlogFeed";
import { useBlogAuthor } from "./use-community";

/** Public posts of one community author, addressed by a public id (BR-208). */
export function AuthorPage({ publicId }: { readonly publicId: string }) {
  const author = useBlogAuthor(publicId);
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-3 p-4">
      <Link to="/blog" search={{ tab: "community" }} className="text-sm text-primary hover:underline">← Cộng đồng</Link>
      {author.error && <p role="alert" className="text-sm text-destructive">{messageForError(author.error)}</p>}
      {author.data && (
        <>
          <h1 className="text-2xl font-semibold">{author.data.displayName}</h1>
          <p className="text-sm text-muted-foreground">{`${String(author.data.postCount)} bài viết`}</p>
          <BlogFeed filter={{ kind: "community", author: publicId }} />
        </>
      )}
    </main>
  );
}
