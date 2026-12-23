import { Department } from "../models/Department.model.js";
import type {
  DepartmentBootstrapExistingRecord,
  DepartmentBootstrapStore,
} from "./departmentBootstrap.js";

function toExistingRecord(document: {
  _id: unknown;
  name: string;
  slug: string;
}): DepartmentBootstrapExistingRecord {
  return {
    id: String(document._id),
    name: document.name,
    slug: document.slug,
  };
}

export function createMongooseDepartmentBootstrapStore(): DepartmentBootstrapStore {
  return {
    async findBySlug(slug) {
      const document = await Department.findOne({ slug })
        .select({ name: 1, slug: 1 })
        .lean()
        .exec();
      return document ? toExistingRecord(document) : null;
    },

    async findByName(name) {
      const document = await Department.findOne({ name })
        .collation({ locale: "en", strength: 2 })
        .select({ name: 1, slug: 1 })
        .lean()
        .exec();
      return document ? toExistingRecord(document) : null;
    },

    async insert(definition) {
      const result = await Department.updateOne(
        { slug: definition.slug },
        {
          $setOnInsert: {
            name: definition.name,
            slug: definition.slug,
            description: definition.description,
            icon: definition.icon,
            isActive: true,
          },
        },
        { upsert: true, runValidators: true },
      ).exec();
      return result.upsertedCount === 1 ? "created" : "existing";
    },
  };
}
