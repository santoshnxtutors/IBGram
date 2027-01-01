import type { SceneName } from "@/lib/resources/deep-pages";

import { PLANES } from "./planes";
import type { Scene } from "./types";

/** Every picture by its name. A new topic adds its own file here. */
export const SCENE: Record<SceneName, Scene> = PLANES;
