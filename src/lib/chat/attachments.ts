/**
 * What a chat attachment may be, for the tutoring chat (`service.ts`) and the
 * class chat (`studio/classroom-chat.ts`). One copy, so the two cannot drift.
 *
 * An allow-list, not a block-list. A chat file stored on disk lands under
 * public/uploads, and Next serves that folder from our own origin, typing each
 * file by its extension. The block-list missed .shtml, .xhtml and .svgz, which
 * a browser opens as a page that runs script. Everything here is a photo, a
 * clip or a document: the /api/media type table minus .svg, plus the iPhone
 * photo formats. Voice notes are .weba and .m4a.
 */
export const ATTACHMENT_EXT =
  /\.(png|jpe?g|gif|webp|avif|heic|heif|pdf|mp3|m4a|oga|ogg|wav|weba|webm|mp4|mov|txt|csv|zip|docx?|xlsx?|pptx?)$/i;

/** Which bubble a stored file is drawn as. */
export const IMAGE_MIME = /^image\/(jpeg|png|gif|webp|avif|heic|heif)$/i;
export const AUDIO_MIME = /^audio\//i;
