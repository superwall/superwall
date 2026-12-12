import { resolveProjectDir } from "@/core/paywalls/pipeline/selection";
import { resolveFramework } from "@/core/paywalls/project/framework";

export async function locateSuperwallDir(dir: string | undefined): Promise<string> {
  const root = resolveProjectDir(dir);
  const framework = await resolveFramework(root);
  return framework.discoverProject(root).superwallDir;
}
