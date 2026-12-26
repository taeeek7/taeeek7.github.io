export default function remarkMermaid() {
  return (tree) => {
    function visit(node) {
      if (!node.children) return;
      for (const child of node.children) {
        if (child.type === 'code' && child.lang === 'mermaid') {
          const source = child.value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          child.type = 'html';
          child.value = `<pre class="mermaid-source">${source}</pre>`;
        } else {
          visit(child);
        }
      }
    }
    visit(tree);
  };
}
