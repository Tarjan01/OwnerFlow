import {
  FileText,
  Image as ImageIcon,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import ReactMarkdown, {
  defaultUrlTransform,
  type Components,
  type ExtraProps,
} from "react-markdown";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkGfm from "remark-gfm";
import { imageReferencePath } from "../projectImageReference";
import {
  projectDocumentReference,
  type ProjectDocumentReference,
} from "../projectDocumentReference";
import type { FormatPath } from "../displayPath";

function isLocalImageLink(url: string): boolean {
  const path = imageReferencePath(url);
  return path !== null && /\.(png|jpe?g|gif|webp)$/i.test(path);
}

function PreviewButton({
  children,
  icon: Icon,
  label,
  title,
  disabled,
  unavailableMessage,
  onOpen,
}: {
  children: ReactNode;
  icon: LucideIcon;
  label?: string;
  title?: string;
  disabled?: boolean;
  unavailableMessage: string;
  onOpen: () => boolean;
}) {
  const [unavailable, setUnavailable] = useState(false);

  return (
    <span className="message__image-reference-wrap">
      <button
        type="button"
        className="message__image-reference"
        disabled={disabled}
        onClick={() => {
          setUnavailable(!onOpen());
        }}
        aria-label={label}
        title={title}
      >
        <Icon size={16} aria-hidden="true" />
        <span>{children}</span>
      </button>
      {unavailable ? (
        <span className="message__image-reference-error" role="status">
          {unavailableMessage}
        </span>
      ) : null}
    </span>
  );
}

const sourceLineTags = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "blockquote",
  "ul",
  "ol",
  "li",
  "pre",
  "table",
  "tr",
  "hr",
]);

function addSourceLines() {
  return function visit(
    parent: Pick<NonNullable<ExtraProps["node"]>, "children">,
  ) {
    for (const child of parent.children) {
      if (child.type !== "element") continue;
      if (child.position && sourceLineTags.has(child.tagName)) {
        child.properties["data-source-line"] = child.position.start.line;
      }
      visit(child);
    }
  };
}

export function MarkdownContent({
  children,
  onOpenImageReference,
  onOpenDocumentReference,
  onOpenMermaidDiagram,
  formatPath,
  trackSourceLines = false,
}: {
  children: string;
  onOpenImageReference?: (source: string) => boolean;
  onOpenDocumentReference?: (reference: ProjectDocumentReference) => boolean;
  onOpenMermaidDiagram?: (source: string) => boolean;
  formatPath?: FormatPath;
  trackSourceLines?: boolean;
}) {
  const components: Components = {
    th: ({ node: _node, children, ...props }) => (
      <th {...props} style={{ ...props.style, minWidth: "4em" }}>
        {children}
      </th>
    ),
    td: ({ node: _node, children, ...props }) => (
      <td {...props} style={{ ...props.style, minWidth: "4em" }}>
        {children}
      </td>
    ),
  };

  if (onOpenImageReference) {
    components.img = ({ node, src, alt, ...props }) =>
      src && /^https?:\/\//i.test(src) ? (
        <img {...props} src={src} alt={alt ?? ""} loading="lazy" />
      ) : (
        <PreviewButton
          icon={ImageIcon}
          label={alt ? `Open image ${alt}` : "Open referenced image"}
          disabled={!src}
          unavailableMessage="Image reference is unavailable."
          onOpen={() => Boolean(src && onOpenImageReference(src))}
        >
          {alt || "Open referenced image"}
        </PreviewButton>
      );
  }

  if (onOpenImageReference || onOpenDocumentReference) {
    components.a = ({ node, href, children, ...props }) => {
      if (onOpenImageReference && href && isLocalImageLink(href)) {
        return (
          <PreviewButton
            icon={ImageIcon}
            unavailableMessage="Image reference is unavailable."
            onOpen={() => onOpenImageReference(href)}
          >
            {children}
          </PreviewButton>
        );
      }
      const reference = href ? projectDocumentReference(href) : null;
      if (reference && onOpenDocumentReference) {
        const plainLabel =
          node?.children.length === 1 && node.children[0]?.type === "text"
            ? node.children[0].value
            : undefined;
        const labelReference =
          plainLabel &&
          !/^file:/i.test(plainLabel) &&
          !(plainLabel.startsWith("/") && plainLabel.includes("\\"))
            ? projectDocumentReference(plainLabel)
            : null;
        const formattedPath =
          labelReference?.path === reference.path &&
          (labelReference.lineNumber === undefined ||
            labelReference.lineNumber === reference.lineNumber)
            ? formatPath?.(reference.path)
            : undefined;
        const shortenedLabel =
          formattedPath && formattedPath !== reference.path
            ? formattedPath +
              (labelReference?.lineNumber === undefined
                ? ""
                : ":" + labelReference.lineNumber)
            : undefined;
        return (
          <PreviewButton
            icon={FileText}
            title={shortenedLabel ? plainLabel : undefined}
            unavailableMessage="Document reference is unavailable."
            onOpen={() => onOpenDocumentReference(reference)}
          >
            {shortenedLabel ?? children}
          </PreviewButton>
        );
      }
      return (
        <a {...props} href={href}>
          {children}
        </a>
      );
    };
  }

  if (onOpenMermaidDiagram) {
    components.code = ({ node, children, className, ...props }) => (
      <>
        {className === "language-mermaid" ? (
          <>
            <PreviewButton
              icon={Workflow}
              unavailableMessage="Diagram preview is unavailable."
              onOpen={() => onOpenMermaidDiagram(String(children).trimEnd())}
            >
              Open Mermaid diagram preview
            </PreviewButton>
            {"\n"}
          </>
        ) : null}
        <code {...props} className={className}>
          {children}
        </code>
      </>
    );
  }

  return (
    <div className="markdown-content">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkCjkFriendly]}
        rehypePlugins={trackSourceLines ? [addSourceLines] : undefined}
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
          if (
            onOpenDocumentReference &&
            key === "href" &&
            node.tagName === "a" &&
            projectDocumentReference(url)
          ) {
            return url;
          }
          return defaultUrlTransform(url);
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
