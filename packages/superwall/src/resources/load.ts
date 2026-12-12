import { importDefault } from "../config/load";
import type { Project } from "../discover";
import { validateResources, type CheckedResources } from "./validate";

type Loader = <T>(file: string | undefined) => Promise<T | undefined>;

const NOT_LOADED = Symbol("not loaded");

const loadOrMark = async (file: string, load: Loader): Promise<unknown> => {
  const definition = await load<unknown>(file);
  return definition === undefined ? NOT_LOADED : definition;
};

export const loadResources = async (
  project: Pick<Project, "surfaces" | "campaigns" | "products">,
  load: Loader = importDefault,
): Promise<CheckedResources> => {
  const diagnostics: string[] = [];
  const campaigns = [];
  for (const campaign of project.campaigns) {
    const definition = await loadOrMark(campaign.file, load);
    if (definition === NOT_LOADED) {
      diagnostics.push(
        `campaigns/${campaign.id}/campaign.ts could not be loaded — check it for errors and that it ends in export default defineCampaign({ … })`,
      );
      continue;
    }
    campaigns.push({ id: campaign.id, definition });
  }
  const products = [];
  for (const product of project.products) {
    const definition = await loadOrMark(product.file, load);
    if (definition === NOT_LOADED) {
      diagnostics.push(
        `products/${product.name}.ts could not be loaded — check it for errors and that it ends in export default defineProduct({ … })`,
      );
      continue;
    }
    products.push({ name: product.name, definition });
  }
  const checked = validateResources(project.surfaces, campaigns, products);
  return { ...checked, diagnostics: [...diagnostics, ...checked.diagnostics] };
};
