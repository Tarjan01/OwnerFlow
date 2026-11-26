import { Image as ImageIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import ReactMarkdown, {
  defaultUrlTransform,
  type Components,
} from "react-markdown";
import remarkGfm from "remark-gfm";
import { imageReferencePath } from "../projectImageReference";

function isLocalImageLink(url: string): boolean {
  const path = imageReferencePath(url);
  return path !== null && /\.(png|jpe?g|gif|webp)$/i.test(path);
}

function ImagePreviewButton({
  source,
  children,
  label,
  onOpen,
}: {
  source?: string;
  children: ReactNode;
  label?: string;
  onOpen: (source: string) => boolean;
}) {
  const [unavailable, setUnavailable] = useState(false);

  return (
    <span className="message__image-reference-wrap">
      <button
        type="button"
        className="message__image-reference"
        disabled={!source}
        onClick={() => {
          if (!source || !onOpen(source)) setUnavailable(true);
        }}
        aria-label={label}
      >
        <ImageIcon size={16} aria-hidden="true" />
        <span>{children}</span>
      </button>
      {unavailable ? (
        <span className="message__image-reference-error" role="status">
          Image reference is unavailable.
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
  const components: Components | undefined = onOpenImageReference
    ? {
        img: ({ src, alt }) =>
          src && /^https?:\/\//i.test(src) ? (
            <img src={src} alt={alt ?? ""} loading="lazy" />
          ) : (
            <ImagePreviewButton
              source={src}
              label={alt ? `Open image ${alt}` : "Open referenced image"}
              onOpen={onOpenImageReference}
            >
              {alt || "Open referenced image"}
            </ImagePreviewButton>
          ),
        a: ({ node, href, children, ...props }) =>
          href && isLocalImageLink(href) ? (
            <ImagePreviewButton source={href} onOpen={onOpenImageReference}>
              {children}
            </ImagePreviewButton>
          ) : (
            <a {...props} href={href}>
              {children}
            </a>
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
          /^file:/i.test(url) &&
          ((key === "src" && node.tagName === "img") ||
            (key === "href" && node.tagName === "a" && isLocalImageLink(url)))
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
