import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { BlogCardGrid } from "@/components/blog/BlogCardGrid";
import { getHomeBlogPosts } from "@/lib/cms/blog";
import { blogPath } from "@/lib/cms/blog-path";

export async function BlogInsights() {
  const posts = await getHomeBlogPosts("ib", 3);
  if (posts.length === 0) return null;

  return (
    <section className="bg-background py-14 md:py-20">
      <div className="mk-container relative">
        <div className="mb-10 flex flex-col items-start justify-between gap-6 md:flex-row md:items-end">
          <div className="max-w-2xl">
            <p className="mk-eyebrow">From the blog</p>
            <h2 className="mk-title mb-4 mt-4">
              Study insights and family resources
            </h2>
            <p className="mk-intro">
              Practical reading for IB and IGCSE families thinking through subjects, revision, deadlines and
              tutor support.
            </p>
          </div>
          <Link
            href="/blog/"
            className="group flex shrink-0 items-center gap-2 py-2 font-bold text-primary transition-colors hover:text-primary/80"
          >
            View All Blogs <ArrowRight className="size-4 transition-transform group-hover:translate-x-1" />
          </Link>
        </div>

        <BlogCardGrid
          posts={posts.map((blog) => ({
            href: blogPath(blog),
            title: blog.title,
            excerpt: blog.excerpt,
            readingTimeMinutes: blog.readingTimeMinutes,
            imageUrl: blog.featuredImageUrl,
            categoryName: blog.categoryName,
            publishedAt: blog.publishedAt,
          }))}
        />
      </div>
    </section>
  );
}
