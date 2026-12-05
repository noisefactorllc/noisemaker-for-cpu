/**
 * Element state key helpers matching upstream shaders/src/runtime/expander.js.
 *
 * An element with an `_id:` keys its state by its instance identity and its
 * resolved, namespaced op name (`id_<identity>@<namespace>.<func>`), in place
 * of its chain and step position. Inside a part, the identity joins enclosing
 * `use` key names (outermost first) with `/`.
 */

/**
 * The pattern of an element's instance identity, the `id` of elementStateKey():
 * its `_id:`, or, inside a part, the `/`-joined key names of its enclosing
 * `use` sites, outermost first, and its own `_id:`. A use's key name can end
 * in `'` (an S010 duplicate), so no instance takes another's identity.
 */
export const ELEMENT_IDENTITY = "[A-Za-z][A-Za-z0-9_]*'*(?:/[A-Za-z][A-Za-z0-9_]*'*)*"

/**
 * The key an element with an `_id:` gives its state: its id and its resolved,
 * namespaced op name.
 * @param {string} id - The element's instance identity
 * @param {string} op - Its resolved op name, such as `synth.reactionDiffusion`
 * @returns {string}
 */
export function elementStateKey(id, op) {
  return `id_${id}@${op}`
}

/**
 * The instance identity of a step with an `_id:` (ELEMENT_IDENTITY).
 * @param {object} step - A compiled step carrying `_id` and optional `idScope`
 * @returns {string}
 */
export function elementIdentity(step) {
  return step.idScope ? `${step.idScope}/${step._id}` : step._id
}
