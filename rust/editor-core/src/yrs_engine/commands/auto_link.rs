//! Only committed local input reaches this planner. Offsets in a URL match are bytes.
use super::PlanningContext;
use crate::command_planner::{code_block_node_name, SemanticCommandPlan, SemanticOperation};
use crate::model::{Fragment, Mark, Node};
use crate::schema::{MarkSpec, NodeSpec, Schema};
use crate::selection::Selection;
use crate::transform::steps::{add_mark_to_set, rebuild_element};
use crate::yrs_engine::{scalar_offset_to_byte, TransactionOrigin};
use linkify::{LinkFinder, LinkKind};
use std::ops::Range;
use std::sync::LazyLock;

const HREF: &str = "href";
const LINK: &str = "link";
const CODE: &str = "code";
const SCHEME_SEPARATOR: &str = "://";
const MAX_TOKEN_BYTES: usize = 4096;
const MIN_TLD_BYTES: usize = 2;
const MAX_HOST_BYTES: usize = 253;
const MAX_LABEL_BYTES: usize = 63;
const OPENING: &str = "([<{\"'“‘";
const CLOSING: &str = ")]>}\"'”’.,;:!?";

static FORBIDDEN: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r#"[\p{Cc}\p{Cf}\\<>"`]"#).expect("valid forbidden URL characters")
});

fn web_url(url: &str) -> bool {
    let Some((scheme, rest)) = url.split_once(SCHEME_SEPARATOR) else {
        return false;
    };
    if !(scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http"))
        || FORBIDDEN.is_match(url)
        || url.split('%').skip(1).any(|escape| {
            !matches!(escape.as_bytes(), [hi, lo, ..] if hi.is_ascii_hexdigit() && lo.is_ascii_hexdigit())
        })
    {
        return false;
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let host = match authority.rsplit_once(':') {
        Some((host, port))
            if port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>().is_ok() =>
        {
            host
        }
        Some(_) => return false,
        None => authority,
    };
    if host.parse::<std::net::Ipv4Addr>().is_ok() {
        return true;
    }
    host.len() <= MAX_HOST_BYTES
        && host.rsplit_once('.').is_some_and(|(_, tld)| {
            tld.len() >= MIN_TLD_BYTES && tld.bytes().all(|b| b.is_ascii_alphabetic())
        })
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= MAX_LABEL_BYTES
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

struct Linker<'a> {
    schema: &'a Schema,
    link: &'a MarkSpec,
    finder: LinkFinder,
    remaining: usize,
}

impl<'a> Linker<'a> {
    fn new(context: &PlanningContext<'a>) -> Option<Self> {
        let schema = context.schema;
        let link = schema.mark_by_html_tag("a").or_else(|| schema.mark(LINK))?;
        link.attrs.get(HREF)?;
        let mut finder = LinkFinder::new();
        finder.kinds(&[LinkKind::Url]);
        Some(Self {
            schema,
            link,
            finder,
            remaining: context.editing_limits.max_operations_per_transaction,
        })
    }

    fn block(&self, name: &str) -> Option<&'a NodeSpec> {
        self.schema.node(name).filter(|_| {
            self.schema.is_text_block(name) && Some(name) != code_block_node_name(self.schema)
        })
    }

    fn allowed(&self, block: &NodeSpec, marks: &[Mark]) -> bool {
        !marks.iter().any(|mark| {
            matches!(mark.mark_type(), LINK | CODE)
                || mark.mark_type() == self.link.name
                || self
                    .schema
                    .mark(mark.mark_type())
                    .is_some_and(|spec| matches!(spec.html_tag.as_deref(), Some("a" | CODE)))
        }) && self
            .schema
            .allows_mark_at(block, self.link, marks.iter().map(Mark::mark_type))
    }

    fn find(&self, token: &str) -> Option<(Range<usize>, Mark)> {
        if token.len() > MAX_TOKEN_BYTES || !token.contains(SCHEME_SEPARATOR) {
            return None;
        }
        let start = token.len() - token.trim_start_matches(|c| OPENING.contains(c)).len();
        let candidate = token[start..].trim_end_matches(['”', '’']);
        // LinkFinder recognises a query, but misses a fragment directly after the host.
        let probe = candidate
            .contains('#')
            .then(|| candidate.replacen('#', "?", 1));
        let found = self
            .finder
            .links(probe.as_deref().unwrap_or(candidate))
            .next()?;
        let url = &candidate[..found.end()];
        if found.start() != 0
            || !candidate[found.end()..]
                .chars()
                .all(|c| CLOSING.contains(c))
            || !web_url(url)
        {
            return None;
        }
        let mark = Mark::new(self.link.name.clone(), [(HREF.into(), url.into())].into());
        crate::transform::validate_input_mark_set(std::slice::from_ref(&mark), self.schema).ok()?;
        Some((start..start + url.len(), mark))
    }

    // A single token can span a change in formatting or the insertion point.
    fn links(&mut self, text: &str) -> Vec<(Range<usize>, Mark)> {
        let mut offset = 0;
        let mut links = Vec::new();
        for part in text.split_inclusive(char::is_whitespace) {
            if self.remaining == 0 {
                break;
            }
            if let Some((range, mark)) = self.find(part.trim_end()) {
                links.push((offset + range.start..offset + range.end, mark));
                self.remaining -= 1;
            }
            offset += part.len();
        }
        links
    }

    fn runs(&mut self, block: &NodeSpec, nodes: &[Node], scope: Range<u32>) -> Option<Vec<Node>> {
        let mut text = String::new();
        let mut spans = Vec::with_capacity(nodes.len());
        for node in nodes {
            let start = text.len();
            if let Some(value) = node.text_str() {
                text.push_str(value);
            } else {
                text.extend(std::iter::repeat_n(' ', node.node_size() as usize));
            }
            spans.push(start..text.len());
        }
        let start = scalar_offset_to_byte(&text, scope.start)?;
        let end = scalar_offset_to_byte(&text, scope.end)?;
        let mut links = self.links(&text[start..end]);
        for (range, _) in &mut links {
            range.start += start;
            range.end += start;
        }
        let mut index = 0;
        links.retain(|(range, _)| {
            while spans[index].end <= range.start {
                index += 1;
            }
            nodes[index..]
                .iter()
                .zip(&spans[index..])
                .take_while(|(_, span)| span.start < range.end)
                .all(|(node, _)| self.allowed(block, node.marks()))
        });
        if links.is_empty() {
            return None;
        }
        Some(self.marked_runs(&text, nodes, spans, &links))
    }

    fn marked_runs(
        &self,
        text: &str,
        nodes: &[Node],
        spans: impl IntoIterator<Item = Range<usize>>,
        links: &[(Range<usize>, Mark)],
    ) -> Vec<Node> {
        let mut output = Vec::new();
        let mut links = links.iter().peekable();
        for (node, span) in nodes.iter().zip(spans) {
            if links
                .peek()
                .is_none_or(|(range, _)| range.start >= span.end)
            {
                output.push(node.clone());
                continue;
            }
            let mut cursor = span.start;
            while let Some((range, mark)) = links.peek() {
                if range.start >= span.end {
                    break;
                }
                if cursor < range.start {
                    output.push(Node::text(
                        text[cursor..range.start].into(),
                        node.marks().to_vec(),
                    ));
                }
                let mut marks = add_mark_to_set(node.marks(), mark);
                self.schema.sort_marks(&mut marks);
                cursor = range.end.min(span.end);
                output.push(Node::text(
                    text[range.start.max(span.start)..cursor].into(),
                    marks,
                ));
                if range.end > span.end {
                    break;
                }
                links.next();
            }
            if cursor < span.end {
                output.push(Node::text(
                    text[cursor..span.end].into(),
                    node.marks().to_vec(),
                ));
            }
        }
        output
    }

    fn replacement(
        &mut self,
        content: &Fragment,
        mut pos: u32,
        scope: &Range<u32>,
    ) -> Option<Fragment> {
        let mut changed = None;
        for (index, node) in content.iter().enumerate() {
            if pos >= scope.end || self.remaining == 0 {
                break;
            }
            let start = pos + 1;
            pos += node.node_size();
            if pos <= scope.start || node.is_void() || node.is_text() {
                continue;
            }
            let children = node.content()?;
            let replacement = if let Some(block) = self.block(node.node_type()) {
                let end = scope.end.saturating_sub(start).min(children.size());
                let from = scope.start.saturating_sub(start);
                if from >= end {
                    continue;
                }
                self.runs(block, children.children(), from..end)
                    .map(|nodes| rebuild_element(node, nodes))
            } else if !self.schema.is_text_block(node.node_type()) {
                self.replacement(children, start, scope).map(|content| {
                    Node::element(node.node_type().into(), node.attrs().clone(), content)
                })
            } else {
                None
            };
            if let Some(replacement) = replacement {
                changed.get_or_insert_with(|| content.children().to_vec())[index] = replacement;
            }
        }
        changed.map(Fragment::from)
    }

    // Read only the unfinished token immediately before the committed input.
    fn prefix(&self, block: &NodeSpec, node: &Node, offset: u32) -> Option<String> {
        let mut end = node.content_size();
        let mut pieces = Vec::new();
        let mut budget = MAX_TOKEN_BYTES;
        for child in node.content()?.iter().rev() {
            let start = end - child.node_size();
            let through = end.min(offset);
            end = start;
            if through <= start {
                continue;
            }
            let Some(text) = child.text_str() else { break };
            let text = if through - start == child.node_size() {
                text
            } else {
                &text[..scalar_offset_to_byte(text, through - start)?]
            };
            let mut left = text.len();
            for ch in text.chars().rev() {
                if ch.is_whitespace() {
                    break;
                }
                budget = budget.checked_sub(ch.len_utf8())?;
                left -= ch.len_utf8();
            }
            if left < text.len() {
                if !self.allowed(block, child.marks()) {
                    return None;
                }
                pieces.push(&text[left..]);
            }
            if left != 0 {
                break;
            }
        }
        pieces.reverse();
        Some(pieces.concat())
    }
}

pub(super) fn link_cells(
    context: &PlanningContext<'_>,
    matrix: &mut crate::tables::paste::TableMatrix,
) {
    let Some(mut linker) = Linker::new(context) else {
        return;
    };
    for cell in matrix.rows.iter_mut().flatten() {
        let Some(blocks) = cell.node.content() else {
            continue;
        };
        if let Some(content) = linker.replacement(blocks, 0, &(0..blocks.size())) {
            cell.node = Node::element(
                cell.node.node_type().into(),
                cell.node.attrs().clone(),
                content,
            );
        }
    }
}

pub(super) fn linked_plan(
    context: &PlanningContext<'_>,
    selection: &Selection,
    plan: &SemanticCommandPlan,
) -> Option<SemanticCommandPlan> {
    let from = selection.from(context.document)?;
    let (operation, preceding) = plan.operations.split_last()?;
    let (text, marks) = match operation {
        SemanticOperation::ReplaceRange {
            from: start,
            to,
            content,
        } => {
            let Selection::Text { head, .. } = plan.selection_after.as_ref()? else {
                return None;
            };
            let content = Linker::new(context)?.replacement(content, *start, &(from..*head))?;
            let mut operations = preceding.to_vec();
            operations.push(SemanticOperation::ReplaceRange {
                from: *start,
                to: *to,
                content,
            });
            return Some(SemanticCommandPlan {
                operations,
                selection_after: plan.selection_after.clone(),
                history: plan.history,
            });
        }
        SemanticOperation::InsertText { pos, text, marks } if *pos == from => {
            (text.as_str(), marks.as_slice())
        }
        SemanticOperation::SplitBlock { pos, .. } | SemanticOperation::InsertNode { pos, .. }
            if *pos == from =>
        {
            ("", &[][..])
        }
        _ => return None,
    };
    let typing = context.origin == TransactionOrigin::LocalInput;
    let check_prefix = typing && (text.is_empty() || text.contains(char::is_whitespace));
    if !check_prefix && !text.contains(SCHEME_SEPARATOR) {
        return None;
    }
    let mut linker = Linker::new(context)?;
    let resolved = context.document.resolve(from).ok()?;
    let node = resolved.parent(context.document);
    let block = linker.block(node.node_type())?;
    if !linker.allowed(block, marks) {
        return None;
    }
    let mut window = if check_prefix {
        linker.prefix(block, node, resolved.parent_offset)?
    } else {
        String::new()
    };
    let incoming = window.len();
    window.push_str(text);
    let mut links = linker.links(&window);
    let (first, mark) = links.first()?;
    let mut linked = plan.clone();
    if first.start < incoming {
        let end = first.end.min(incoming);
        linked.operations.insert(
            0,
            SemanticOperation::AddMark {
                from: from - window[first.start..incoming].chars().count() as u32,
                to: from - window[end..incoming].chars().count() as u32,
                mark: mark.clone(),
            },
        );
        if first.end <= incoming {
            links.remove(0);
        }
    }
    if !links.is_empty() {
        let runs = linker.marked_runs(
            &window,
            &[Node::text(text.into(), marks.to_vec())],
            std::iter::once(incoming..window.len()),
            &links,
        );
        *linked.operations.last_mut()? = SemanticOperation::ReplaceRange {
            from,
            to: from,
            content: Fragment::from(runs),
        };
    }
    Some(linked)
}
