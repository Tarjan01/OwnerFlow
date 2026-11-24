import { Image as ImageIcon } from "lucide-react";
import { useState } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";

function MessageImageReference({
  src,
  alt,
  onOpen,
}: {
  src?: string;
  alt?: string;
  onOpen: (source: string) => boolean;
}) {
  const [unavailable, setUnavailable] = useState(false);

  if (src && /^https?:\/\//i.test(src)) {
    return <img src={src} alt={alt ?? ""} loading="lazy" />;
  }

  return (
    <span className="message__image-reference-wrap">
      <button
        type="button"
        className="message__image-reference"
        disabled={!src}
        onClick={() => {
          if (!src || !onOpen(src)) setUnavailable(true);
        }}
        aria-label={alt ? `Open image ${alt}` : "Open referenced image"}
      >
        <ImageIcon size={16} aria-hidden="true" />
        <span>{alt || "Open referenced image"}</span>
      </button>
      {unavailable ? (
        <span className="message__image-reference-error" role="status">
          Image is outside the project or unavailable.
        </span>
      ) : null}
    </span>
  );
}

export function MarkdownContent({
  children,
  onOpenImageReference,
}: {
  children: string;
  onOpenImageReference?: (source: string) => boolean;
}) {
  const components = onOpenImageReference
    ? {
        img: ({ src, alt }: { src?: string; alt?: string }) => (
          <MessageImageReference
            src={src}
            alt={alt}
            onOpen={onOpenImageReference}
          />
        ),
      }
    : undefined;

  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={components}
      urlTransform={(url, key, node) => {
        if (
          onOpenImageReference &&
          key === "src" &&
          node.tagName === "img" &&
          /^file:/i.test(url)
        ) {
          return url;
        }
        return defaultUrlTransform(url);
      }}
    >
      {children}
    </ReactMarkdown>
  );
}
