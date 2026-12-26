/**
 * `SourceProvider` over a loaded Aidoku source runtime.
 *
 * Only search has been proven against a real `.aix` package, so that is all this provider
 * answers. Every other operation rejects by name instead of resolving to an empty list or a
 * fabricated series: a wrong answer is worse than a visible refusal.
 */
import {
  joinId,
  nativeId,
  paged,
  type Paged,
  type ProviderKind,
  type Series,
  type Source,
  type SourceProvider,
} from "../../../api/source";
import { proxiedImage } from "../../pages";
import type { AidokuSourceInfo } from "./aidoku-package";
import type { AidokuManga } from "./postcard";
import type { AidokuRuntime } from "../../extensions/worker/aidoku-runtime";

const KIND: ProviderKind = "aidoku";

export interface AidokuProviderOptions {
  packageId: string;
  info: AidokuSourceInfo;
  runtime: AidokuRuntime;
  /** Injectable for tests; defaults to the app's `/api/img` helper. */
  image?: (url: string) => string;
}

function nonEmpty(value: string | null | undefined): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function seriesOf(manga: AidokuManga, image: (url: string) => string): Series {
  const series: Series = {
    id: joinId(KIND, manga.key),
    provider: KIND,
    title: manga.title,
  };
  const cover = nonEmpty(manga.cover);
  if (cover !== undefined) series.cover = image(cover);
  const author = nonEmpty(manga.authors?.[0]) ?? nonEmpty(manga.artists?.[0]);
  if (author !== undefined) series.author = author;
  const description = nonEmpty(manga.description);
  if (description !== undefined) series.description = description;
  const url = nonEmpty(manga.url);
  if (url !== undefined) series.url = url;
  return series;
}

export function createAidokuProvider(options: AidokuProviderOptions): SourceProvider {
  const { packageId, info, runtime } = options;
  const image = options.image ?? proxiedImage;
  const sourceId = joinId(KIND, packageId);

  const unsupported = (operation: string): Promise<never> =>
    Promise.reject(
      new Error(`${packageId} ${operation}() is not supported yet: only search has been proven`),
    );

  return {
    kind: KIND,
    // No server progress mirror yet; this app's own database is the only writer.
    ownsProgress: true,

    sources: async (): Promise<Source[]> => {
      const source: Source = {
        id: sourceId,
        provider: KIND,
        name: info.name,
        baseUrl: info.url,
        nsfw: info.contentRating >= 2,
      };
      const lang = nonEmpty(info.languages[0]);
      if (lang !== undefined) source.lang = lang;
      return [source];
    },

    popular: () => unsupported("popular"),
    latest: () => unsupported("latest"),

    search: async (id, query, page, _filters): Promise<Paged<Series>> => {
      nativeId(id, KIND);
      const result = await runtime.search(query, page);
      return paged(
        result.entries.map((manga) => seriesOf(manga, image)),
        result.hasNext,
      );
    },

    filters: () => unsupported("filters"),
    details: () => unsupported("details"),
    chapters: () => unsupported("chapters"),
    pages: () => unsupported("pages"),
    setRead: () => unsupported("setRead"),
    readState: () => unsupported("readState"),
  };
}
