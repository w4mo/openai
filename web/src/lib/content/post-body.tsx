import "server-only";
import type { MDXComponents } from "mdx/types";
import type { EntityLinkOptions } from "./entity-links";
import { compileMdx } from "./mdx";
import type { Post } from "./repository";

export interface PostBodyProps {
  post: Pick<Post, "body" | "lang" | "filePath" | "componentsUsed">;
  /**
   * Element/component map, e.g. `{ h2: MyH2, table: DataTableWrapper, KeyTakeaways }`.
   * Must include every allowlisted custom component listed in `post.componentsUsed`.
   */
  components?: MDXComponents;
  /** Automatic entity links (`getEntityLinkOptions(post)`); omit to render the body as written. */
  entityLinks?: EntityLinkOptions;
}

/**
 * Renders a post body as a React Server Component.
 * GFM tables and footnotes, heading ids (rehype-slug), automatic entity links
 * and `rel="noopener noreferrer"` on external links are built in.
 */
export async function PostBody({ post, components = {}, entityLinks }: PostBodyProps) {
  const missing = post.componentsUsed.filter((name) => !(name in components));
  if (missing.length > 0) {
    throw new Error(
      `PostBody: ${post.filePath} uses <${missing.join(">, <")}> but no such component was passed in \`components\``,
    );
  }
  const Content = await compileMdx(post.body, post.lang, post.filePath, { entityLinks });
  return <Content components={components} />;
}
