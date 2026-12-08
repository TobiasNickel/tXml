/**
 * @author: Tobias Nickel
 * @created: 06.04.2015
 * I needed a small xmlparser that can be used in a worker.
 */

/**
 * Internal safety net against stack overflow from recursive tree walking
 * (stringify, simplify, filter, toContentString) on very deep trees, e.g.
 * user-constructed ones. Output of parse() is already bounded by the
 * maxDepth option (default 1000), so this only kicks in for explicitly
 * opted-in depths or hand-built trees. Throws a normal catchable Error
 * instead of crashing with RangeError: Maximum call stack size exceeded.
 */
var MAX_TREE_DEPTH = 1000;

function treeDepthError() {
    return new Error('Maximum tree depth of ' + MAX_TREE_DEPTH + ' exceeded');
}

/**
 * Decode XML entities in text and attribute values.
 * Unknown or malformed entities are left unchanged.
 * @param {string} value
 * @returns {string}
 */
function decodeEntities(value) {
    return value.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, function(match, entity) {
        if (entity === 'amp') return '&';
        if (entity === 'lt') return '<';
        if (entity === 'gt') return '>';
        if (entity === 'quot') return '"';
        if (entity === 'apos') return "'";

        if (entity[0] === '#') {
            var isHex = entity[1] === 'x' || entity[1] === 'X';
            var num = parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
            if (!Number.isNaN(num) && num >= 0 && num <= 0x10FFFF) {
                try {
                    return String.fromCodePoint(num);
                } catch (e) {
                    return match;
                }
            }
        }

        return match;
    });
}

/**
 * Encode text for safe XML serialization.
 * @param {string} value
 * @returns {string}
 */
function encodeTextEntities(value) {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

/**
 * Encode attribute values for safe XML serialization.
 * @param {string} value
 * @returns {string}
 */
function encodeAttributeEntities(value) {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

/**
 * parseXML / html into a DOM Object. with no validation and some failure tolerance
 * @param {string} S your XML to parse
 * @param {import('./tXml').ParseOptions} [options] all other options:
 * @return {(import('./tXml').TNode | string)[] | any}
 */
export function parse(S, options) {
    "txml";
    options = options || {};

    var pos = options.pos || 0;
    var keepComments = !!options.keepComments;
    var keepWhitespace = options.keepWhitespace !== undefined ? !!options.keepWhitespace : !!options.keepWhitespaces;
    var decodeEntitiesEnabled = !!options.decodeEntities;
    var skipXmlDeclaration = !!options.skipXmlDeclaration;
    // Guard against uncontrolled recursion (parser DoS, CWE-674):
    // parseChildren and parseNode recurse once per nesting level, so deeply
    // nested documents could crash the process with a RangeError before.
    var maxDepth = options.maxDepth !== undefined ? options.maxDepth : 1000;
    var depth = 0;

    var openBracket = "<";
    var openBracketCC = "<".charCodeAt(0);
    var closeBracket = ">";
    var closeBracketCC = ">".charCodeAt(0);
    var minusCC = "-".charCodeAt(0);
    var slashCC = "/".charCodeAt(0);
    var questionMarkCC = '?'.charCodeAt(0);
    var exclamationCC = '!'.charCodeAt(0);
    var singleQuoteCC = "'".charCodeAt(0);
    var doubleQuoteCC = '"'.charCodeAt(0);
    var equalSignCC = '='.charCodeAt(0);
    var openCornerBracketCC = '['.charCodeAt(0);
    var closeCornerBracketCC = ']'.charCodeAt(0);
    var questionCC = '?'.charCodeAt(0);
    var underscoreCC = '_'.charCodeAt(0);
    var colonCC = ':'.charCodeAt(0);

    function isXmlDeclarationTag(tagName) {
        return typeof tagName === 'string' && tagName.toLowerCase() === '?xml';
    }


    /**
     * parsing a list of entries
     * @param {string} tagName
     * @returns {(import('./tXml').TNode | string)[]}
     */
    function parseChildren(tagName) {
        var children = [];
        while (S[pos]) {
            if (S.charCodeAt(pos) == openBracketCC) {
                if (S.charCodeAt(pos + 1) === slashCC) {
                    var closeStart = pos + 2;
                    pos = S.indexOf(closeBracket, pos);

                    var closeTag = S.substring(closeStart, pos)
                    if (closeTag.indexOf(tagName) == -1) {
                        var parsedText = S.substring(0, pos).split('\n');
                        throw new Error(
                            'Unexpected close tag\nLine: ' + (parsedText.length - 1) +
                            '\nColumn: ' + (parsedText[parsedText.length - 1].length + 1) +
                            '\nChar: ' + S[pos]
                        );
                    }

                    if (pos + 1) pos += 1

                    return children;
                } else if (S.charCodeAt(pos + 1) === exclamationCC) {
                    if (S.charCodeAt(pos + 2) == minusCC) {
                        //comment support
                        const startCommentPos = pos;
                        while (pos !== -1 && !(S.charCodeAt(pos) === closeBracketCC && S.charCodeAt(pos - 1) == minusCC && S.charCodeAt(pos - 2) == minusCC && pos != -1)) {
                            pos = S.indexOf(closeBracket, pos + 1);
                        }
                        if (pos === -1) {
                            pos = S.length
                        }
                        if (keepComments) {
                            children.push(S.substring(startCommentPos, pos + 1));
                        }
                    } else if (
                        S.charCodeAt(pos + 2) === openCornerBracketCC &&
                        S.charCodeAt(pos + 8) === openCornerBracketCC &&
                        S.substr(pos + 3, 5).toLowerCase() === 'cdata'
                    ) {
                        // cdata
                        var cdataEndIndex = S.indexOf(']]>', pos);
                        if (cdataEndIndex == -1) {
                            children.push(S.substr(pos + 9));
                            pos = S.length;
                        } else {
                            children.push(S.substring(pos + 9, cdataEndIndex));
                            pos = cdataEndIndex + 3;
                        }
                        continue;
                    } else {
                        // doctypesupport
                        const startDoctype = pos + 1;
                        pos += 2;
                        var encapsuled = false;
                        while (S[pos]) {
                            var dCc = S.charCodeAt(pos);
                            if (dCc === doubleQuoteCC || dCc === singleQuoteCC) {
                                // quoted literal (entity value, SYSTEM/PUBLIC id):
                                // skip to the matching quote so ']' and '>' inside
                                // literals don't end the doctype early
                                var quoteEnd = S.indexOf(S[pos], pos + 1);
                                pos = quoteEnd === -1 ? S.length : quoteEnd + 1;
                                continue;
                            }
                            if (
                                dCc === exclamationCC &&
                                S.charCodeAt(pos + 1) === minusCC &&
                                S.charCodeAt(pos + 2) === minusCC
                            ) {
                                // comment inside the internal subset
                                var dCommentEnd = S.indexOf('-->', pos);
                                pos = dCommentEnd === -1 ? S.length : dCommentEnd + 3;
                                continue;
                            }
                            if (dCc === questionMarkCC) {
                                // processing instruction inside the internal subset
                                var dPiEnd = S.indexOf('?>', pos);
                                pos = dPiEnd === -1 ? S.length : dPiEnd + 2;
                                continue;
                            }
                            if (dCc === openCornerBracketCC) {
                                encapsuled = true;
                            } else if (dCc === closeCornerBracketCC && encapsuled) {
                                encapsuled = false;
                            } else if (dCc === closeBracketCC) {
                                if (!encapsuled) {
                                    break;
                                }
                            }
                            pos++;
                        }
                        children.push(S.substring(startDoctype, pos));
                    }
                    pos++;
                    continue;
                }
                var node = parseNode();
                if (skipXmlDeclaration && isXmlDeclarationTag(node.tagName)) {
                    continue;
                }
                children.push(node);
            } else {
                var text = parseText();
                if (keepWhitespace) {
                    if (text.length > 0) {
                        children.push(text);
                    }
                } else {
                    var trimmed = text.trim();
                    if (trimmed.length > 0) {
                        children.push(trimmed);
                    }
                }
                pos++;
            }
        }
        return children;
    }

    /**
     *    returns the text outside of texts until the first '<'
     * @returns {string}
     */
    function parseText() {
        var start = pos;
        pos = S.indexOf(openBracket, pos) - 1;
        if (pos === -2)
            pos = S.length;
        var text = S.slice(start, pos + 1);
        return decodeEntitiesEnabled ? decodeEntities(text) : text;
    }
    /**
     *    returns text until the first nonAlphabetic letter
     * @returns {string}
     */
    var nameSpacer = '\r\n\t>/= ';

    function parseName() {
        var start = pos;
        while (nameSpacer.indexOf(S[pos]) === -1 && S[pos]) {
            pos++;
        }
        return S.slice(start, pos);
    }
    /**
     *    is parsing a node, including tagName, Attributes and its children,
     * to parse children it uses the parseChildren again, that makes the parsing recursive
     * @returns {import('./tXml').TNode}
     */
    var SelfClosingTags = options.selfClosingTags || options.noChildNodes || ['img', 'br', 'input', 'meta', 'link', 'hr'];

    function parseNode() {
        pos++;
        const tagName = parseName();
        const isProcessingInstruction = tagName[0] === '?';
        const instructionContentStart = pos;
        // a processing instruction may contain any character except '?>'
        // (PI ::= '<?' PITarget (S (Char* - (Char* '?>' Char*)))? '?>')
        const instructionEnd = isProcessingInstruction ? S.indexOf('?>', pos) : -1;
        /** @type {Record<string, string | null>} */
        let attributes = {};
        /** @type {(import('./tXml').TNode | string)[]} */
        let children = [];

        // parsing attributes
        while (
            S[pos] &&
            S.charCodeAt(pos) !== closeBracketCC &&
            !(isProcessingInstruction && S.charCodeAt(pos) === questionMarkCC && S.charCodeAt(pos + 1) === closeBracketCC)
        ) {
            var c = S.charCodeAt(pos);
            // XML NameStartChar: A-Z a-z, '_', ':', or any non-ASCII character
            if ((c > 64 && c < 91) || (c > 96 && c < 123) || c === underscoreCC || c === colonCC || c > 127) {
                var name = parseName();
                /** @type {string | null} */
                var value = null;

                // Skip whitespace after the attribute name.
                while (S.charCodeAt(pos) === 32 || S.charCodeAt(pos) === 9 || S.charCodeAt(pos) === 10 || S.charCodeAt(pos) === 13) {
                    pos++;
                }

                if (S.charCodeAt(pos) === equalSignCC) {
                    pos++;

                    // Skip whitespace after '='.
                    while (S.charCodeAt(pos) === 32 || S.charCodeAt(pos) === 9 || S.charCodeAt(pos) === 10 || S.charCodeAt(pos) === 13) {
                        pos++;
                    }

                    var code = S.charCodeAt(pos);
                    if (code === singleQuoteCC || code === doubleQuoteCC) {
                        var quotePos = pos;
                        value = parseString();
                        if (isProcessingInstruction && (pos === -1 || pos > instructionEnd)) {
                            // a quote after '=' in a PI does not start an attribute
                            // value that reaches into or past the end of the PI:
                            // drop pseudo-attributes, keep the PI content as text
                            // and continue parsing after '?>'
                            attributes = {};
                            pos = instructionEnd === -1 ? S.length : instructionEnd;
                            break;
                        }
                        if (pos === -1) {
                            // unterminated attribute value: fail loudly instead of
                            // silently dropping the rest of the document
                            var valueParsedText = S.substring(0, quotePos).split('\n');
                            throw new Error(
                                'Unterminated attribute value in <' + tagName + '>\nLine: ' +
                                (valueParsedText.length - 1) +
                                '\nColumn: ' + (valueParsedText[valueParsedText.length - 1].length + 1) +
                                '\nChar: ' + S[quotePos]
                            );
                        }
                    } else if (code && code !== closeBracketCC) {
                        // HTML-style unquoted attribute value: read until whitespace, '/', or '>'.
                        var valueStart = pos;
                        while (S[pos] && nameSpacer.indexOf(S[pos]) === -1) {
                            pos++;
                        }
                        value = S.slice(valueStart, pos);
                        if (decodeEntitiesEnabled) {
                            value = decodeEntities(value);
                        }
                    }
                }
                attributes[name] = value;
                continue;
            }
            pos++;
        }

        const isExplicitSelfClosed = !isProcessingInstruction && S.charCodeAt(pos - 1) === slashCC;

        if (isProcessingInstruction) {
            var instructionContent = S.slice(instructionContentStart, pos).trim();

            if (instructionContent.length > 0 && Object.keys(attributes).length === 0) {
                children = [instructionContent];
            }

            if (S.charCodeAt(pos) === questionMarkCC && S.charCodeAt(pos + 1) === closeBracketCC) {
                pos += 2;
            } else if (S.charCodeAt(pos) === closeBracketCC) {
                pos += 1;
            }

            return {
                tagName,
                attributes,
                children,
            };
        }

        // optional parsing of children
        if (S.charCodeAt(pos - 1) !== slashCC && S.charCodeAt(pos - 1) !== questionCC) {
            if (tagName == "script") {
                var start = pos + 1;
                var scriptEnd = S.indexOf('</script>', pos);
                if (scriptEnd === -1) {
                    // unclosed <script>: the rest of the input is its content
                    // (without this fallback indexOf's -1 would jump pos
                    // back to the start and re-parse the document forever)
                    children = [S.slice(start)];
                    pos = S.length;
                } else {
                    children = [S.slice(start, scriptEnd)];
                    pos = scriptEnd + 9;
                }
            } else if (tagName == "style") {
                var start = pos + 1;
                var styleEnd = S.indexOf('</style>', pos);
                if (styleEnd === -1) {
                    children = [S.slice(start)];
                    pos = S.length;
                } else {
                    children = [S.slice(start, styleEnd)];
                    pos = styleEnd + 8;
                }
            } else if (SelfClosingTags.indexOf(tagName) === -1) {
                pos++;
                depth++;
                if (depth > maxDepth) {
                    throw new Error('Maximum element nesting depth of ' + maxDepth + ' exceeded while parsing');
                }
                children = parseChildren(tagName);
                depth--;
            } else {
                pos++
            }
        } else {
            pos++;
        }
        const node = {
            tagName,
            attributes,
            children,
        };

        if (isExplicitSelfClosed) {
            Object.defineProperty(node, 'selfClosed', {
                value: true,
                enumerable: false,
                writable: true,
                configurable: true,
            });
        }

        return node;
    }

    /**
     *    is parsing a string, that starts with a char and with the same usually  ' or "
     * @returns {string}
     */

    function parseString() {
        var startChar = S[pos];
        var startpos = pos + 1;
        pos = S.indexOf(startChar, startpos);
        var value = S.slice(startpos, pos);
        return decodeEntitiesEnabled ? decodeEntities(value) : value;
    }

    /**
     * Find elements by attribute name and value using regex
     * @returns {number}
     */
    function findElements() {
        if (!options || !options.attrName || !options.attrValue) return -1;
        var r = new RegExp('\\s' + options.attrName + '\\s*=[\'"]' + options.attrValue + '[\'"]').exec(S)
        if (r) {
            return r.index;
        } else {
            return -1;
        }
    }

    /** @type {(import('./tXml').TNode | string)[] | import('./tXml').TNode} */
    var out;
    
    if (options.attrValue !== undefined) {
        options.attrName = options.attrName || 'id';
        out = [];

        while ((pos = findElements()) !== -1) {
            pos = S.lastIndexOf('<', pos);
            if (pos !== -1) {
                out.push(parseNode());
            }
            S = S.substr(pos);
            pos = 0;
        }
    } else if (options.parseNode) {
        out = parseNode();
        while (skipXmlDeclaration && typeof out === 'object' && out && isXmlDeclarationTag(out.tagName)) {
            out = parseNode();
        }
    } else {
        out = parseChildren('');
    }

    if (options.filter && Array.isArray(out)) {
        out = filter(out, options.filter);
    }

    if (options.simplify) {
        const arrOut = Array.isArray(out) ? out : [out];
        // @ts-ignore - simplify returns different type structure
        return simplify(arrOut);
    }

    if (options.setPos && typeof out === 'object' && !Array.isArray(out)) {
        // @ts-ignore - adding pos property dynamically
        out.pos = pos;
    }

    // @ts-ignore - return type varies based on options
    return out;
}

/**
 * transform the DomObject to an object that is like the object of PHP`s simple_xml_load_*() methods.
 * this format helps you to write code that is more likely to keep your program working, even if there are small changes in the XML schema.
 * be aware, that it is not possible to reproduce the original xml from a simplified version, because the order of elements is not saved.
 * therefore your program will be more flexible and easier to read.
 *
 * @param {(import('./tXml').TNode | string)[]} children the childrenList
 * @returns {Record<string, any> | string}
 */
export function simplify(children) {
    return simplifyAtDepth(children, 0);
}

/**
 * @param {(import('./tXml').TNode | string)[] | string} children
 * @param {number} depth
 */
function simplifyAtDepth(children, depth) {
    if (depth > MAX_TREE_DEPTH) {
        throw treeDepthError();
    }

    if (typeof children === 'string') {
        // parse() bounds its own depth, so restarting the count is safe
        return simplify(parse(children));
    }

    if (!Array.isArray(children)) {
        throw new TypeError('simplify() expects parsed node array or XML string');
    }

    /** @type {Record<string, any>} */
    var out = {};
    
    if (!children.length) {
        return '';
    }

    if (children.length === 1 && typeof children[0] == 'string') {
        return children[0];
    }
    
    // map each object
    children.forEach(function(child) {
        if (typeof child !== 'object') {
            return;
        }
        if (!out[child.tagName])
            out[child.tagName] = [];
        var kids = simplifyAtDepth(child.children, depth + 1);
        out[child.tagName].push(kids);
        if (Object.keys(child.attributes).length && typeof kids === 'object' && !Array.isArray(kids)) {
            kids._attributes = child.attributes;
        }
    });

    for (var i in out) {
        if (out[i].length == 1) {
            out[i] = out[i][0];
        }
    }

    return out;
}


/**
 * similar to simplify, but lost less
 *
 * @param {(import('./tXml').TNode | string)[]} children the childrenList
 * @param {Record<string, string | null>} [parentAttributes]
 * @returns {Record<string, any> | string | {_attributes: Record<string, string | null>, value: string}}
 */
export function simplifyLostLess(children, parentAttributes = {}) {
    return simplifyLostLessAtDepth(children, parentAttributes, 0);
}

/**
 * @param {(import('./tXml').TNode | string)[]} children
 * @param {Record<string, any>} parentAttributes
 * @param {number} depth
 */
function simplifyLostLessAtDepth(children, parentAttributes, depth) {
    if (depth > MAX_TREE_DEPTH) {
        throw treeDepthError();
    }

    /** @type {Record<string, any>} */
    var out = {};
    
    if (!children.length) {
        return out;
    }

    if (children.length === 1 && typeof children[0] == 'string') {
        return Object.keys(parentAttributes).length ? {
            _attributes: parentAttributes,
            value: children[0]
        } : children[0];
    }
    
    // map each object
    children.forEach(function(child) {
        if (typeof child !== 'object') {
            return;
        }
        if (!out[child.tagName])
            out[child.tagName] = [];
        var kids = simplifyLostLessAtDepth(child.children || [], child.attributes, depth + 1);
        out[child.tagName].push(kids);
        if (Object.keys(child.attributes).length && typeof kids === 'object' && !Array.isArray(kids)) {
            kids._attributes = child.attributes;
        }
    });

    return out;
}

/**
 * behaves the same way as Array.filter, if the filter method return true, the element is in the resultList
 * @param {(import('./tXml').TNode | string)[]} children the children of a node
 * @param {(node: import('./tXml').TNode, index: number, depth: number, path: string) => boolean} f the filter method
 * @param {number} [dept]
 * @param {string} [path]
 * @returns {import('./tXml').TNode[]}
 */
export function filter(children, f, dept = 0, path = '') {
    /** @type {import('./tXml').TNode[]} */
    var out = [];

    /**
     * @param {(import('./tXml').TNode | string)[]} nodes
     * @param {number} depth
     * @param {string} currentPath
     */
    function walk(nodes, depth, currentPath) {
        if (depth > MAX_TREE_DEPTH) {
            throw treeDepthError();
        }
        nodes.forEach(function(child, i) {
            if (typeof child !== 'object') return;

            if (f(child, i, depth, currentPath)) {
                out.push(child);
            }

            if (child.children) {
                walk(child.children, depth + 1, (currentPath ? currentPath + '.' : '') + i + '.' + child.tagName);
            }
        });
    }

    walk(children, dept, path);
    return out;
}

/**
 * stringify a previously parsed string object.
 * this is useful,
 *  1. to remove whitespace
 * 2. to recreate xml data, with some changed data.
 * @param {import('./tXml').TNode | (import('./tXml').TNode | string)[]} O the object to Stringify
 * @param {import('./tXml').StringifyOptions} [options] stringify options
 */
export function stringify(O, options) {
    if (!O) return '';

    options = options || {};
    var encodeEntitiesEnabled = !!options.encodeEntities;
    var keepWhitespace = options.keepWhitespace !== undefined ? !!options.keepWhitespace : !!options.keepWhitespaces;
    var selfCloseEmpty = options.selfCloseEmpty !== false;
    
    var out = '';

    /**
     * @param {(import('./tXml').TNode | string)[]} nodes
     */
    function writeChildren(nodes, depth) {
        if (nodes) {
            for (var i = 0; i < nodes.length; i++) {
                var node = nodes[i];
                if (typeof node === 'string') {
                    var textNode = keepWhitespace ? node : node.trim();
                    out += encodeEntitiesEnabled ? encodeTextEntities(textNode) : textNode;
                } else if (node) {
                    writeNode(node, depth);
                }
            }
        }
    }

    /**
     * @param {(import('./tXml').TNode | string)[] | undefined} nodes
     * @returns {boolean}
     */
    function hasSerializableChildren(nodes) {
        if (!nodes || nodes.length === 0) {
            return false;
        }

        for (var i = 0; i < nodes.length; i++) {
            var child = nodes[i];
            if (typeof child === 'string') {
                var textNode = keepWhitespace ? child : child.trim();
                if (textNode.length > 0) {
                    return true;
                }
            } else if (child) {
                return true;
            }
        }

        return false;
    }

    /**
    * @param {import('./tXml').TNode} N
     */
    function writeNode(N, depth) {
        if (!N) return;
        if (depth > MAX_TREE_DEPTH) {
            throw treeDepthError();
        }
        out += "<" + N.tagName;
        for (var i in N.attributes) {
            var attrValue = N.attributes[i];
            if (attrValue === null) {
                out += ' ' + i;
            } else if (encodeEntitiesEnabled) {
                out += ' ' + i + '="' + encodeAttributeEntities(attrValue.trim()) + '"';
            } else if (attrValue.indexOf('"') === -1) {
                out += ' ' + i + '="' + attrValue.trim() + '"';
            } else {
                out += ' ' + i + "='" + attrValue.trim() + "'";
            }
        }
        if (N.tagName[0] === '?') {
            if (N.children && N.children.length) {
                var instructionPayload = N.children.filter(function(child) {
                    return typeof child === 'string';
                }).join(' ').trim();
                if (instructionPayload.length > 0) {
                    out += ' ' + instructionPayload;
                }
            }
            out += '?>';
            return;
        }

        if (N.selfClosed === true) {
            out += '/>';
            return;
        }

        if (selfCloseEmpty && !hasSerializableChildren(N.children)) {
            out += '/>';
            return;
        }

        out += '>';
        writeChildren(N.children, depth + 1);
        out += '</' + N.tagName + '>';
    }
    writeChildren(Array.isArray(O) ? O : [O], 0);

    return out;
}


/**
 * use this method to read the text content, of some node.
 * It is great if you have mixed content like:
 * this text has some <b>big</b> text and a <a href=''>link</a>
 * @param {import('./tXml').TNode | (import('./tXml').TNode | string)[] | string} tDom
 * @return {string}
 */
export function toContentString(tDom) {
    return toContentStringAtDepth(tDom, 0);
}

/**
 * @param {import('./tXml').TNode | (import('./tXml').TNode | string)[] | string} tDom
 * @param {number} depth
 */
function toContentStringAtDepth(tDom, depth) {
    if (depth > MAX_TREE_DEPTH) {
        throw treeDepthError();
    }
    if (Array.isArray(tDom)) {
        var out = '';
        tDom.forEach(function(e) {
            // arrays don't add depth; only element nodes do, so the count
            // matches the number of nesting levels
            out += ' ' + toContentStringAtDepth(e, depth);
            out = out.trim();
        });
        return out;
    } else if (typeof tDom === 'object' && tDom !== null) {
        return toContentStringAtDepth(tDom.children, depth + 1)
    } else {
        return ' ' + tDom;
    }
}

/**
 * @param {string} S
 * @param {string} id
 * @param {boolean} [simplified]
 * @returns {import('./tXml').TNode | Record<string, any> | string | undefined}
 */
export function getElementById(S, id, simplified) {
    var out = parse(S, {
        attrValue: id
    });
    return simplified ? simplify(out) : out[0];
}

/**
 * @param {string} S
 * @param {string} classname
 * @param {boolean} [simplified]
 * @returns {(import('./tXml').TNode | string)[] | Record<string, any> | string}
 */
export function getElementsByClassName(S, classname, simplified) {
    const out = parse(S, {
        attrName: 'class',
        attrValue: '[a-zA-Z0-9- ]*' + classname + '[a-zA-Z0-9- ]*'
    });
    return simplified ? simplify(out) : out;
}

/**
 * Type guard to check if a node is a text node (string).
 * Useful for filtering and type narrowing when working with mixed node arrays.
 * 
 * @param {import('./tXml').TNode | string} node - The node to check
 * @returns {node is string} True if the node is a string (text node)
 * @example
 * const parsed = parse('<div>Hello <span>World</span></div>');
 * parsed[0].children.forEach(child => {
 *   if (isTextNode(child)) {
 *     console.log('Text:', child);
 *   }
 * });
 */
export function isTextNode(node) {
    return typeof node === 'string';
}

/**
 * Type guard to check if a node is an element node (TNode object).
 * Useful for filtering and type narrowing when working with mixed node arrays.
 * 
 * @param {import('./tXml').TNode | string} node - The node to check
 * @returns {node is import('./tXml').TNode} True if the node is a TNode (element node)
 * @example
 * const parsed = parse('<div>Hello <span>World</span></div>');
 * parsed[0].children.forEach(child => {
 *   if (isElementNode(child)) {
 *     console.log('Element:', child.tagName);
 *   }
 * });
 */
export function isElementNode(node) {
    return typeof node === 'object' && node !== null && 'tagName' in node;
}
