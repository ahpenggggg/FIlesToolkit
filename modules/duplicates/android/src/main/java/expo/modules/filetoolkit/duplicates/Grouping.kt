package expo.modules.filetoolkit.duplicates

/**
 * Czkawka's similar-images grouping (connect_results_simplified): every item joins the closest item within reach,
 * which becomes its group's parent. Closest links are settled first, a parent never becomes a child, and a child
 * moves to a closer parent when one turns up. Each item ends up in at most one group: a parent and its children.
 */
object Grouping {
    /** [from] can be parent of [to], [distance] apart. */
    class Link(val from: Int, val distance: Int, val to: Int)

    class Star(val parent: Int, val children: List<Pair<Int, Int>>) // (node, distance to parent)

    /**
     * @param multi nodes that stand for several items already (identical hashes): always parents, never children.
     * @param links within-reach pairs, both directions (a link *to* a [multi] node is ignored).
     */
    fun stars(nodes: Int, multi: BooleanArray, links: List<Link>): List<Star> {
        val sorted = links.filter { !multi[it.to] && it.from != it.to }
            .sortedWith(compareBy<Link> { it.distance }.thenBy { it.from }.thenBy { it.to })
        val parents = LinkedHashMap<Int, Int>() // parent → number of children
        val parentOf = HashMap<Int, IntArray>() // child → (parent, distance)

        for (l in sorted) {
            val orig = l.from
            val comp = l.to
            val d = l.distance
            if (parents.containsKey(comp)) continue // already a parent of others

            var compParent = -1
            val had = parentOf[comp]
            if (had != null) {
                if (had[1] > d) compParent = had[0] else continue // has a parent at least as close
            }

            val mine = parentOf[orig]
            if (mine != null) {
                if (mine[1] <= d) continue // orig is a child of something closer: leave it
                val left = (parents[mine[0]] ?: 1) - 1
                if (left <= 0 && !multi[mine[0]]) parents.remove(mine[0]) else parents[mine[0]] = left
                parentOf.remove(orig)
                parents[orig] = 1
            } else {
                parents[orig] = (parents[orig] ?: 0) + 1
            }

            parentOf[comp] = intArrayOf(orig, d)
            if (compParent >= 0) parents[compParent]?.let { parents[compParent] = it - 1 }
        }
        for (i in 0 until nodes) if (multi[i] && !parents.containsKey(i)) parents[i] = 0

        val children = HashMap<Int, MutableList<Pair<Int, Int>>>()
        for ((child, pd) in parentOf) children.getOrPut(pd[0]) { mutableListOf() } += child to pd[1]
        return parents.keys.mapNotNull { p ->
            val kids = children[p].orEmpty().sortedBy { it.first }
            if (kids.isEmpty() && !multi[p]) null else Star(p, kids)
        }
    }
}
