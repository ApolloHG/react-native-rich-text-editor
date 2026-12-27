import { isPlainRecord } from './JsonObject';
import { withMentionsSchema } from './mentionSchema';
import { RESERVED_WIRE_NODE_TYPES } from './atomPolicy';
import { withAtomsSchema, type AtomNodeDefinition } from './atoms';
import { validateAttributeSpec } from './attributeValidation';
import {
    defineSchema,
    type AttrSpec,
    type MarkSpec,
    type NodeSpec,
    type SchemaDefinition,
    type SchemaSpec,
} from './schemaDefinition';

export interface ExtensionAttributes {
    /** A public node name such as heading targets all its native variants. */
    readonly types: readonly string[];
    readonly attrs: Record<string, AttrSpec>;
}

export interface ExtensionSchema {
    readonly nodes?: SchemaSpec['nodes'];
    readonly marks?: SchemaSpec['marks'];
    readonly attributes?: readonly ExtensionAttributes[];
}

type NamedSchema = ExtensionSchema & { name: string };
type AttributeTargets = Map<string, (NodeSpec | MarkSpec)[]>;

function applyAttributes(targets: AttributeTargets, extension: NamedSchema): void {
    for (const { types, attrs } of extension.attributes ?? []) {
        if (!Array.isArray(types) || !types.length || !isPlainRecord(attrs)) {
            throw new Error(
                `Extension '${extension.name}' requires attribute types and declarations`
            );
        }

        const entries = Object.entries(attrs);

        for (const [ name, spec ] of entries) {
            validateAttributeSpec(spec, name);
        }

        for (const type of types) {
            const matches = typeof type === 'string' ? targets.get(type) : undefined;

            if (!matches) {
                throw new Error(
                    `Extension '${extension.name}' targets unknown type '${String(type)}'`
                );
            }

            for (const target of matches) {
                if ('html' in target && target.html != null) {
                    throw new Error(
                        `Extension '${extension.name}' must declare attributes on '${type}' alongside its HTML mapping`
                    );
                }

                for (const [ name ] of entries) {
                    if (
                        Object.prototype.hasOwnProperty.call(target.attrs ?? {}, name) ||
                        ('json' in target &&
                            Object.prototype.hasOwnProperty.call(target.json?.attrs ?? {}, name))
                    ) {
                        throw new Error(
                            `Extension '${extension.name}' duplicates attribute '${type}.${name}'`
                        );
                    }
                }

                target.attrs = { ...target.attrs, ...attrs };
            }
        }
    }
}

export function composeExtensionSchema(
    base: SchemaDefinition,
    extensions: readonly NamedSchema[],
    atoms: readonly AtomNodeDefinition<any>[],
    mentions: boolean
): SchemaDefinition {
    const initial = mentions ? withMentionsSchema(base) : base;
    const nodes = initial.nodes.map(node => ({ ...node }));
    const marks = initial.marks.map(mark => ({ ...mark }));
    const markTags = new Set(marks.map(mark => mark.htmlTag?.toLowerCase()));

    const names = new Set([
        ...nodes.flatMap(node => (node.json ? [ node.name, node.json.type ] : [ node.name ])),
        ...marks.map(mark => mark.name),
    ]);

    for (const atom of atoms) {
        if (names.has(atom.name) && !nodes.some(node => node.name === atom.name)) {
            throw new Error(`Atom '${atom.name}' conflicts with an existing schema type`);
        }

        names.add(atom.name);
    }

    for (const extension of extensions) {
        if (
            (extension.nodes !== undefined && !isPlainRecord(extension.nodes)) ||
            (extension.marks !== undefined && !isPlainRecord(extension.marks)) ||
            (extension.attributes !== undefined && !Array.isArray(extension.attributes))
        ) {
            throw new Error(`Extension '${extension.name}' has invalid schema declarations`);
        }

        const added = defineSchema({ nodes: extension.nodes ?? {}, marks: extension.marks });

        const projections = new Set(
            added.nodes.flatMap(node => (node.json ? [ node.json.type ] : []))
        );

        for (const name of [
            ...added.nodes.map(node => node.name),
            ...added.marks.map(mark => mark.name),
            ...projections,
        ]) {
            if (!name.trim() || name !== name.trim() || RESERVED_WIRE_NODE_TYPES.has(name)) {
                throw new Error(`Extension '${extension.name}' has invalid schema type '${name}'`);
            }

            if (names.has(name)) {
                throw new Error(`Extension '${extension.name}' duplicates schema type '${name}'`);
            }

            names.add(name);
        }

        for (const mark of added.marks) {
            if (mark.htmlTag != null) {
                if (markTags.has(mark.htmlTag)) {
                    throw new Error(
                        `Extension '${extension.name}' duplicates mark tag <${mark.htmlTag}>. Omit the tag to serialize '${mark.name}' by name.`
                    );
                }

                markTags.add(mark.htmlTag);
            }
        }

        nodes.push(...added.nodes);
        marks.push(...added.marks);
    }

    const schema = withAtomsSchema({ nodes, marks }, atoms);
    const targets: AttributeTargets = new Map();

    for (const spec of [ ...schema.nodes, ...schema.marks ]) {
        targets.set(spec.name, [ spec ]);

        if ('json' in spec && spec.json != null) {
            const variants = targets.get(spec.json.type) ?? [];
            variants.push(spec);
            targets.set(spec.json.type, variants);
        }
    }

    for (const extension of extensions) {
        applyAttributes(targets, extension);
    }

    return schema;
}
