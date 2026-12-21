import { useMessages, useUiLocale } from "@/lib/i18n/react";
import { translate } from "@/lib/i18n/core";
import { DEFAULT_UI_LOCALE } from "@/lib/i18n/locale";
import { requestOk } from "@/lib/ui/api-response";

import { MentionPicker } from "./mention-picker";
import { mentionToken, readMention, type MentionUser } from "@/lib/mentions";
import { bodyLength, forumBodyLength, emojiIds, emojiToken, type FaceEmoji } from "@/lib/face-emojis";
import { FORUM_ELEMENT_COUNT, forumElementToken } from "@/lib/forum-elements";
import { ForumElementNode } from "@/app/discussions/element-node";
import { EditorEmojis, FaceEmojiNode } from "@/app/components/emojis/editor-node";
import { resolveEmojis } from "@/app/components/emojis/client";
import { Button } from "@/app/components/ui/button";
import { cn } from "@/lib/ui/cn";
import { ForumBody } from "@/app/discussions/shared";
import { FORUM_BODY_LENGTH, FORUM_IMAGE_COUNT, FORUM_POST_BODY_LENGTH } from "@/lib/forum";
import { Extension, Node as TiptapNode } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import HardBreak from "@tiptap/extension-hard-break";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { Dropcursor, Placeholder, UndoRedo } from "@tiptap/extensions";
import { closeHistory } from "@tiptap/pm/history";
import { Fragment, Slice } from "@tiptap/pm/model";
import { type SelectionBookmark, Plugin, TextSelection } from "@tiptap/pm/state";

import { type NodeViewProps, EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor } from "@tiptap/react";

import { X } from "lucide-react";
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";

import { editorDocument, imageContent, inlineSlice, readDocument, textContent } from "@/app/discussions/editor-document";
import { createImageProcessor } from "@/app/discussions/image-processor";
import { type DraftImage, cloneDraftImage, selectDraftImages } from "@/app/discussions/images";


const UserMentionNode = TiptapNode.create({
  name: "userMention", inline: true, group: "inline", atom: true,
  addAttributes: () => ({ id: { default: null }, displayName: { default: "" } }),
  parseHTML: () => [{ tag: "span[data-user-mention]", getAttrs: (element) => readMention(element.getAttribute("data-user-mention") ?? "") ?? false }],
  renderHTML: ({ node }) => ["span", { "data-user-mention": mentionToken({ id: node.attrs.id, displayName: node.attrs.displayName }), class: "text-primary" }, `@${node.attrs.displayName}`],
});

const EMPTY_EMOJIS: FaceEmoji[] = [];

export type BodyEditorHandle = {
  readContent: () => Promise<ReturnType<typeof readDocument> | null>;
  mention: () => void;
  insertFiles: (files: File[]) => void;
  insertText: (text: string) => void;
  wrapText: (opening: string, closing: string, sample?: string, sampleSelectionStart?: number) => void;
  insertEmoji: (emoji: FaceEmoji, options?: { focus?: boolean }) => void;
  insertElement: (source: string) => void;
  focus: () => void;
};

function ImageNode({ node, selected, editor, deleteNode }: NodeViewProps) {
  const t = useMessages();
  return (
    <NodeViewWrapper
      as="span"
      className="relative my-2 block w-fit max-w-full rounded-[2px] data-selected:outline-2 data-selected:outline-primary data-selected:outline-offset-2"
      contentEditable={false}
      data-selected={selected || undefined}
    >
      <img
        src={node.attrs.src}
        alt={t("image.body")}
        width={640}
        height={360}
        draggable
        data-drag-handle
        className="block h-auto max-h-64 w-auto max-w-full object-contain"
        loading="lazy"
      />
      {selected && editor.isEditable ? (
        <Button
          type="button"
          size="icon"
          variant="neutral"
          className="absolute top-1 right-1"
          aria-label={t("image.deleteSelected")}
          title={t("image.delete")}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (editor.isEditable) {
              deleteNode();
              editor.commands.focus();
            }
          }}
        >
          <X />
        </Button>
      ) : null}
      {node.attrs.error ? (
        <span role="alert" className="block text-sm text-destructive">
          {node.attrs.error}
        </span>
      ) : null}
    </NodeViewWrapper>
  );
}

const ForumImageNode = TiptapNode.create({
  name: "forumImage",
  inline: true,
  group: "inline",
  atom: true,
  draggable: true,
  addAttributes: () => ({
    key: { default: null },
    src: { default: null },
    error: { default: null, rendered: false },
  }),
  parseHTML: () => [
    {
      tag: "img[data-forum-image]",
      getAttrs: (element) => ({
        key: element.getAttribute("data-forum-image"),
      }),
    },
  ],
  renderHTML: ({ node }) => [
    "img",
    {
      "data-forum-image": node.attrs.key,
      src: node.attrs.src,
      alt: translate(DEFAULT_UI_LOCALE, "image.body"),
    },
  ],
  addNodeView: () => ReactNodeViewRenderer(ImageNode, { as: "span" }),
});

export function BodyEditor({
  body,
  images,
  busy,
  topic,
  onChange,
  onBusyChange,
  onError,
  onCompositionChange,
  ref,
  textOnly = false,
  allowMentions = true,
  forumElements = false,
  canEditElements = false,
  maxLength,
  enforceMaxLength = true,
  inputId = "forum-body",
  inputLabel: providedInputLabel,
  placeholder: providedPlaceholder,
  autoFocus = false,
  emojis = EMPTY_EMOJIS,
  preview = false,
  forumDraft = false,
  className,
}: {
  preview?: boolean;
  forumDraft?: boolean;
  className?: string;
  textOnly?: boolean;
  allowMentions?: boolean;
  forumElements?: boolean;
  canEditElements?: boolean;
  maxLength?: number;
  enforceMaxLength?: boolean;
  inputId?: string;
  inputLabel?: string;
  placeholder?: string;
  autoFocus?: boolean;
  emojis?: FaceEmoji[];
  body: string;
  images: DraftImage[];
  busy: boolean;
  topic: boolean;
  onChange: (body: string, images: DraftImage[]) => void;
  onBusyChange: (value: boolean) => void;
  onError: (message: string) => void;
  onCompositionChange: (value: boolean) => void;
  ref?: Ref<BodyEditorHandle>;
}) {
  const t = useMessages();
  const locale = useUiLocale();
  const inputLabel = providedInputLabel ?? t("editor.body");
  const placeholder = providedPlaceholder ?? t("editor.placeholder");
  const placeholderRef = useRef(placeholder);
  placeholderRef.current = placeholder;
  const elementPlaceholder = t("forum.element.placeholder");
  const elementPlaceholderRef = useRef(elementPlaceholder);
  elementPlaceholderRef.current = elementPlaceholder;
  const limit =
    maxLength ?? (topic ? FORUM_BODY_LENGTH : FORUM_POST_BODY_LENGTH);
  const contentLength = forumElements ? forumBodyLength : bodyLength;
  const [mentionOpen, setMentionOpen] = useState(false);
  const mentionBookmark = useRef<SelectionBookmark | null>(null);
  const mentionHost = useRef<HTMLDivElement>(null);
  const [loadedEmojis, setLoadedEmojis] = useState<FaceEmoji[]>([]);
  const [emojiError, setEmojiError] = useState("");
  const [retry, setRetry] = useState(0);
  const idsKey = JSON.stringify(emojiIds(body));
  useEffect(() => {
    const controller = new AbortController();
    void resolveEmojis(JSON.parse(idsKey) as number[], controller.signal)
      .then((items) => {
        setLoadedEmojis(items);
        setEmojiError("");
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setEmojiError(
            error instanceof Error ? error.message : t("editor.emojiFailure"),
          );
      });
    return () => controller.abort();
  }, [idsKey, retry, t]);
  const emojiMap = new Map(
    [...emojis, ...loadedEmojis].map((emoji) => [emoji.id, emoji]),
  );
  // Keep resources removed by editing alive for undo/redo until the draft ends.
  const [assets] = useState(
    () => new Map(images.map((image) => [image.key, image])),
  );
  const [imageLimit] = useState(() => Math.max(FORUM_IMAGE_COUNT, images.filter((image) => image.uploaded).length));
  const processor = useRef<ReturnType<typeof createImageProcessor> | null>(
    null,
  );
  const mounted = useRef(true);
  const pending = useRef<{ bookmark: SelectionBookmark } | null>(null);
  const composing = useRef(false);
  const compositionFrame = useRef<number | null>(null);
  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    extensions: [
      Document.extend({ content: "paragraph" }),
      Paragraph.extend({
        addKeyboardShortcuts() {
          return { Enter: () => this.editor.commands.setHardBreak() };
        },
      }),
      Text,
      HardBreak,
      ...(textOnly ? [] : [ForumImageNode]),
      ...(forumElements ? [ForumElementNode.configure({
        canEdit: canEditElements,
        fallbackText: () => elementPlaceholderRef.current,
      })] : []),
      FaceEmojiNode,
      ...(allowMentions ? [UserMentionNode] : []),
      UndoRedo,
      Dropcursor.configure({ color: "var(--color-primary)", width: 2 }),
      Placeholder.configure({ placeholder: () => placeholderRef.current }),
      Extension.create({
        name: "forumLimits",
        addProseMirrorPlugins() {
          return [
            new Plugin({
              filterTransaction(transaction) {
                if (!transaction.docChanged) return true;
                const value = readDocument(transaction.doc, assets);
                return (
                  (!enforceMaxLength || contentLength(value.body) <= limit) &&
                  (!forumElements || (value.body.match(/:html_/g)?.length ?? 0) <= FORUM_ELEMENT_COUNT) &&
                  value.images.length <= imageLimit &&
                  new Set(value.images.map((image) => image.key)).size ===
                    value.images.length
                );
              },
            }),
          ];
        },
      }),
    ],
    content: editorDocument(body, images, allowMentions, forumElements),
    editorProps: {
      attributes: {
        id: inputId,
        role: "textbox",
        "aria-label": inputLabel,
        "aria-multiline": "true",
        class: "min-h-16 p-3 outline-none text-[15px] leading-[1.7] [overflow-wrap:anywhere] whitespace-pre-wrap group-data-[topic=true]/body-editor:min-h-48 group-data-[topic=false]/body-editor:max-h-[min(32dvh,20rem)] group-data-[topic=false]/body-editor:overflow-y-auto [&_p]:m-0 [&_.is-editor-empty:first-child]:before:content-[attr(data-placeholder)] [&_.is-editor-empty:first-child]:before:text-muted [&_.is-editor-empty:first-child]:before:float-left [&_.is-editor-empty:first-child]:before:pointer-events-none [&_.is-editor-empty:first-child]:before:h-0 [&_[data-node-view-wrapper]]:whitespace-normal [&_.node-faceEmoji]:inline-flex [&_.node-faceEmoji]:align-bottom [[data-forum-fullscreen=true]_&]:flex-1 [[data-forum-fullscreen=true]_&]:max-h-none [[data-forum-fullscreen=true]_&]:overflow-y-visible",
      },
      handleTextInput: (view, from, to, text) => {
        if (!allowMentions || text !== "@" || view.composing || busy || pending.current) return false;
        const preceding = view.state.doc.textBetween(Math.max(0, from - 1), from, "\n", "\ufffc");
        if (/[A-Za-z0-9._%+/@:-]/.test(preceding)) return false;
        view.dispatch(view.state.tr.insertText(text, from, to));
        mentionBookmark.current = TextSelection.create(view.state.doc, from, from + 1).getBookmark();
        setMentionOpen(true);
        return true;
      },
      handleDOMEvents: {
        beforeinput: (view, event) => {
          // A single multiline insertText can otherwise create sibling
          // paragraphs outside the editor's one-paragraph document.
          if (!forumDraft || !event.cancelable || event.isComposing || event.inputType !== "insertText" ||
              !event.data || !/[\r\n]/.test(event.data)) return false;
          event.preventDefault();
          return view.pasteText(event.data);
        },
        compositionstart: () => {
          if (compositionFrame.current !== null) cancelAnimationFrame(compositionFrame.current);
          compositionFrame.current = null;
          composing.current = true;
          onCompositionChange(true);
          return false;
        },
        compositionend: () => {
          composing.current = false;
          if (editor && !editor.isDestroyed) {
            const value = readDocument(editor.state.doc, assets);
            onChange(value.body, value.images);
          }
          // The final input/ProseMirror transaction can follow compositionend.
          // Publish subsequent updates, but defer content replacement and keyboard
          // submission until the final transaction has landed.
          if (compositionFrame.current !== null) cancelAnimationFrame(compositionFrame.current);
          compositionFrame.current = requestAnimationFrame(() => {
            compositionFrame.current = null;
            if (!editor || editor.isDestroyed) return;
            onCompositionChange(false);
            const value = readDocument(editor.state.doc, assets);
            onChange(value.body, value.images);
            if (!allowMentions || busy || pending.current) return;
            const { from, empty } = editor.state.selection;
            const text = editor.state.doc.textBetween(Math.max(0, from - 2), from, "\n", "\ufffc");
            if (empty && text.endsWith("@") && !/[A-Za-z0-9._%+/@:-]/.test(text.slice(0, -1))) {
              mentionBookmark.current = TextSelection.create(editor.state.doc, from - 1, from).getBookmark();
              setMentionOpen(true);
            }
          });
          return false;
        },
      },
      // The default plain-text parser merges consecutive line breaks into
      // a single paragraph boundary. Let inlineSlice split the original lines.
      clipboardTextParser: forumDraft
        ? (text, context) => new Slice(Fragment.from(context.doc.type.schema.text(text.replace(/\r\n?/g, "\n"))), 0, 0)
        : undefined,
      transformPasted: (slice, view) =>
        inlineSlice(slice, view.state.schema, assets),
      clipboardTextSerializer: (slice) =>
        slice.content.textBetween(0, slice.content.size, "\n", (node) =>
          node.type.name === "hardBreak"
            ? "\n"
            : node.type.name === "userMention"
              ? mentionToken({ id: node.attrs.id, displayName: node.attrs.displayName })
            : node.type.name === "faceEmoji"
              ? emojiToken(node.attrs.id)
              : node.type.name === "forumElement"
                ? forumElementToken(node.attrs.source)
              : "",
        ),
      handlePaste: (view, event, slice) => {
        if (busy || pending.current) return true;
        const data = event.clipboardData;
        // External HTML may discard indentation or empty blocks. Keep the
        // clipboard text when the slice contains no editor-specific nodes.
        if (forumDraft && data?.types.includes("text/html") && !data.files.length &&
            slice.content.content.every(node => node.isText || node.type.name === "hardBreak")) {
          const text = data.getData("text/plain");
          if (text) return view.pasteText(text);
        }
        if (textOnly) return false;
        const files = Array.from(data?.files ?? []);
        // Internal HTML represents an editable slice, even if the browser also provides a file.
        if (
          slice.content.content.some((node) => node.type.name === "forumImage")
        )
          void insertSlice(slice);
        else if (files.length) void insertFiles(files);
        else return false;
        return true;
      },
      handleDrop: (view, event, slice, moved) => {
        if (busy || pending.current) return true;
        if (textOnly) return false;
        if (moved) return false;
        const files = Array.from(event.dataTransfer?.files ?? []);
        const point = view.posAtCoords({
          left: event.clientX,
          top: event.clientY,
        });
        if (point) editor?.commands.setTextSelection(point.pos);
        if (files.length) void insertFiles(files);
        else void insertSlice(inlineSlice(slice, view.state.schema, assets));
        return true;
      },
    },
    onTransaction: ({ transaction }) => {
      if (mentionBookmark.current) mentionBookmark.current = mentionBookmark.current.map(transaction.mapping);
      if (pending.current)
        pending.current.bookmark = pending.current.bookmark.map(
          transaction.mapping,
        );
    },
    onUpdate: ({ editor }) => {
      // Publishing preedit text rerenders the controlled editor while the IME
      // still owns its text node and selection.
      if (composing.current || editor.view.composing) return;
      const value = readDocument(editor.state.doc, assets);
      onChange(value.body, value.images);
    },
  });

  useEffect(() => {
    if (!editor) return;
    for (const image of images) assets.set(image.key, image);
    if (composing.current || editor.view.composing || compositionFrame.current !== null) return;
    // Forum editors are keyed by draft. React receives copies for preview and
    // persistence, which must never overwrite more recent editor transactions.
    const current = forumDraft ? null : readDocument(editor.state.doc, assets);
    if (
      current && (current.body !== body ||
        JSON.stringify(current.images.map((image) => [image.key, image.offset])) !==
          JSON.stringify(images.map((image) => [image.key, image.offset])))
    ) {
      editor.commands.setContent(editorDocument(body, images, allowMentions, forumElements), {
        emitUpdate: false,
      });
    } else {
      const transaction = editor.state.tr;
      transaction.doc.descendants((node, pos) => {
        if (node.type.name !== "forumImage") return;
        const image = assets.get(node.attrs.key);
        if (
          image &&
          (node.attrs.src !== image.preview ||
            node.attrs.error !== (image.error ?? null))
        )
          transaction.setNodeMarkup(pos, undefined, imageContent(image).attrs);
      });
      if (transaction.docChanged)
        editor.view.dispatch(
          transaction
            .setMeta("addToHistory", false)
            .setMeta("preventUpdate", true),
        );
    }
  }, [editor, body, images, assets, allowMentions, forumElements, forumDraft]);
  useEffect(() => {
    editor?.setEditable(!busy, false);
  }, [editor, busy]);
  useEffect(() => {
    if (editor && autoFocus) editor.commands.focus("end");
  }, [editor, autoFocus]);

  async function insert(content: (current: DraftImage[]) => Promise<Slice>) {
    if (!editor || editor.isDestroyed || busy || pending.current) return;
    pending.current = { bookmark: editor.state.selection.getBookmark() };
    onBusyChange(true);
    onError("");
    try {
      const { from, to } = editor.state.selection;
      const remaining: DraftImage[] = [];
      editor.state.doc.descendants((node, pos) => {
        const image =
          node.type.name === "forumImage"
            ? assets.get(node.attrs.key)
            : undefined;
        if (image && (pos < from || pos >= to)) remaining.push(image);
      });
      const slice = await content(remaining);
      if (!mounted.current || editor.isDestroyed) return;
      const transaction = closeHistory(editor.state.tr);
      transaction.setSelection(
        pending.current.bookmark.resolve(transaction.doc),
      );
      transaction.replaceSelection(slice).scrollIntoView();
      const result = readDocument(transaction.doc, assets);
      if (enforceMaxLength && contentLength(result.body) > limit)
        throw new Error(t("editor.insertLimit"));
      editor.view.dispatch(transaction);
      editor.view.dispatch(closeHistory(editor.state.tr));
      requestAnimationFrame(() => {
        if (!editor.isDestroyed) editor.commands.focus();
      });
    } catch (error) {
      if (mounted.current)
        onError(error instanceof Error ? error.message : t("editor.imageFailure"));
    } finally {
      pending.current = null;
      if (mounted.current) onBusyChange(false);
    }
  }
  function insertFiles(files: File[]) {
    if (!files.length) return;
    return insert(async () => {
      const imageProcessor = (processor.current ??= createImageProcessor());
      if (
        readDocument(editor!.state.doc, assets).images.length + files.length >
        FORUM_IMAGE_COUNT
      )
        throw new Error(t("editor.imageLimit"));
      const added = await selectDraftImages(files, (file) => imageProcessor.process(file, locale), locale);
      if (!mounted.current) {
        for (const image of added) URL.revokeObjectURL(image.preview);
        throw new Error(t("editor.imageCanceled"));
      }
      for (const image of added) assets.set(image.key, image);
      return new Slice(
        Fragment.from(
          added.map((image) =>
            editor!.schema.nodeFromJSON(imageContent(image)),
          ),
        ),
        0,
        0,
      );
    });
  }
  function insertSlice(slice: Slice) {
    return insert(async () => {
      const { from, to } = editor!.state.selection;
      const present = new Set<string>();
      editor!.state.doc.descendants((node, pos) => {
        if (node.type.name === "forumImage" && (pos < from || pos >= to))
          present.add(node.attrs.key);
      });
      const nodes = [];
      for (const node of slice.content.content) {
        const source =
          node.type.name === "forumImage"
            ? assets.get(node.attrs.key)
            : undefined;
        if (!source || !present.has(source.key)) {
          nodes.push(node);
          if (source) present.add(source.key);
          continue;
        }
        // A second occurrence gets its own upload identity under the existing one-image/one-slot contract.
        let file = source.file;
        if (!file) {
          const response = await requestOk(source.preview, {
            signal: AbortSignal.timeout(15000),
            credentials: "same-origin",
          });

          file = new File([await response.blob()], "image", {
            type: `image/${source.uploaded!.format}`,
          });
        }
        const copy = await cloneDraftImage(file, locale);
        if (!mounted.current) {
          URL.revokeObjectURL(copy.preview);
          throw new Error(t("editor.imageCanceled"));
        }
        assets.set(copy.key, copy);
        nodes.push(editor!.schema.nodeFromJSON(imageContent(copy)));
        present.add(copy.key);
      }
      return new Slice(Fragment.from(nodes), 0, 0);
    });
  }
  function closeMention(user?: MentionUser, restoreFocus = true) {
    if (editor && !editor.isDestroyed) {
      const selection = mentionBookmark.current?.resolve(editor.state.doc);
      if (user && !busy && selection) {
        const transaction = editor.state.tr.setSelection(selection).replaceSelectionWith(editor.schema.nodes.userMention.create(user));
        transaction.insertText(" ");
        const value = readDocument(transaction.doc, assets);
        if (enforceMaxLength && contentLength(value.body) > limit) { onError(t("editor.mentionLimit")); return; }
        editor.view.dispatch(transaction);
      } else if (selection && restoreFocus) {
        editor.commands.setTextSelection(selection.to);
      }
      if (restoreFocus) requestAnimationFrame(() => { if (!editor.isDestroyed) editor.commands.focus(); });
    }
    mentionBookmark.current = null;
    setMentionOpen(false);
  }
  useImperativeHandle(ref, () => ({
    readContent: async () => {
      if (!editor || editor.isDestroyed || composing.current || editor.view.composing || pending.current) return null;
      // A native replacement and submit can occur in the same browser task,
      // before ProseMirror's DOM observer has delivered the final transaction.
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (!mounted.current || editor.isDestroyed || composing.current || editor.view.composing || pending.current) return null;
      return readDocument(editor.state.doc, assets);
    },
    mention: () => {
      if (!allowMentions || !editor || busy || pending.current) return;
      if (mentionOpen) { closeMention(); return; }
      mentionBookmark.current = editor.state.selection.getBookmark();
      setMentionOpen(true);
    },
    insertFiles: (files) => {
      if (!textOnly) void insertFiles(files);
    },
    insertEmoji: (emoji, options) => {
      if (!busy && !pending.current) {
        setLoadedEmojis((current) => [
          ...current.filter((item) => item.id !== emoji.id),
          emoji,
        ]);
        const chain = editor?.chain();
        if (options?.focus !== false) chain?.focus();
        chain
          ?.insertContent({ type: "faceEmoji", attrs: { id: emoji.id } })
          .run();
      }
    },
    insertText: (text) => {
      if (!busy && !pending.current)
        editor?.chain().focus().insertContent(textContent(text, allowMentions, forumElements)).run();
    },
    wrapText: (opening, closing, sample = "", sampleSelectionStart = 0) => {
      if (!editor || editor.isDestroyed || busy || pending.current) return;
      // Select All can include the single paragraph's opening and closing tokens.
      const from = Math.max(1, editor.state.selection.from);
      const to = Math.min(editor.state.doc.content.size - 1, editor.state.selection.to);
      const prefix = opening + (from === to ? sample : "");
      // Insert around the existing slice so images, mentions and emoji nodes
      // retain their identity; both tags form one undo step.
      const transaction = closeHistory(editor.state.tr)
        .insertText(closing, to)
        .insertText(prefix, from);
      const selectionStart = from + opening.length + (from === to ? sampleSelectionStart : 0);
      transaction.setSelection(TextSelection.create(transaction.doc, selectionStart, to + prefix.length));
      if (enforceMaxLength && contentLength(readDocument(transaction.doc, assets).body) > limit) {
        onError(t("editor.formatLimit"));
        return;
      }
      editor.view.dispatch(transaction.scrollIntoView());
      editor.view.dispatch(closeHistory(editor.state.tr));
      editor.commands.focus();
    },
    insertElement: (source) => {
      if (!forumElements || !canEditElements || !editor || busy || pending.current) return;
      const value = readDocument(editor.state.doc, assets);
      if ((value.body.match(/:html_/g)?.length ?? 0) >= FORUM_ELEMENT_COUNT) {
        onError(t("editor.elementLimit"));
        return;
      }
      editor.chain().focus().insertContent({ type: "forumElement", attrs: { source } }).run();
    },
    focus: () => {
      editor?.commands.focus();
    },
  }));

  useEffect(() => {
    mounted.current = true;
    const resources = assets;
    return () => {
      mounted.current = false;
      if (compositionFrame.current !== null) cancelAnimationFrame(compositionFrame.current);
      processor.current?.dispose();
      processor.current = null;
      for (const image of resources.values())
        if (image.preview.startsWith("blob:"))
          URL.revokeObjectURL(image.preview);
    };
  }, [assets]);

  return (
    <EditorEmojis.Provider value={emojiMap}>
      {emojiError ? (
        <div role="status" className="text-sm">
          {emojiError}
          <Button
            type="button"
            variant="ghost"
            onClick={() => setRetry((value) => value + 1)}
          >
            {t("editor.retryEmoji")}
          </Button>
        </div>
      ) : null}
      <div ref={mentionHost} className="contents">
        {mentionOpen && allowMentions && !busy ? <MentionPicker container={mentionHost.current?.closest<HTMLElement>("[data-forum-fullscreen=true]") ?? null} anchor={editor?.view.dom ?? null} inputId={inputId} onSelect={closeMention} onClose={(restoreFocus) => closeMention(undefined, restoreFocus)} /> : null}
      </div>
      <div className={preview ? "hidden" : "contents"}>
        <EditorContent
          editor={editor}
          data-topic={topic}
          className={cn("group/body-editor min-w-0 rounded-md border border-border bg-card focus-within:ring-2 focus-within:ring-primary/20 [[data-forum-fullscreen=true]_&]:flex [[data-forum-fullscreen=true]_&]:flex-1 [[data-forum-fullscreen=true]_&]:flex-col", className)}
        />
      </div>
      {preview ? (
        <div
          role="region"
          aria-label={t("editor.preview", { label: inputLabel })}
          data-topic={topic}
          className={cn("group/body-editor min-w-0 rounded-md border border-border bg-card [[data-forum-fullscreen=true]_&]:flex [[data-forum-fullscreen=true]_&]:flex-1 [[data-forum-fullscreen=true]_&]:flex-col", className)}
        >
          <div data-forum-body-preview className="min-h-16 p-3 group-data-[topic=true]/body-editor:min-h-48 group-data-[topic=false]/body-editor:max-h-[min(32dvh,20rem)] group-data-[topic=false]/body-editor:overflow-y-auto [[data-forum-fullscreen=true]_&]:flex-1 [[data-forum-fullscreen=true]_&]:max-h-none [[data-forum-fullscreen=true]_&]:overflow-y-visible">
            <ForumBody
              body={body}
              emojis={[...emojiMap.values()]}
              interactiveElements={false}
              images={images.map((image, index) => ({
                offset: image.offset,
                content: <img key={image.key} src={image.preview} alt={t("image.bodyIndex", { index: index + 1 })} width={640} height={360} className="my-2 block h-auto max-h-64 w-auto max-w-full object-contain" />,
              }))}
            />
          </div>
        </div>
      ) : null}
    </EditorEmojis.Provider>
  );
}
