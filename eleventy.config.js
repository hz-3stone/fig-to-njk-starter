/** @param {import("@11ty/eleventy").UserConfig} eleventyConfig */
export default function (eleventyConfig) {
  // Pass through generated CSS and extracted Figma images to dist/assets/
  eleventyConfig.addPassthroughCopy("src/assets");

  // Watch generated CSS so Eleventy dev server reloads cleanly
  eleventyConfig.addWatchTarget("src/assets/css/");

  return {
    dir: {
      input: "src",
      includes: "_includes",
      data: "_data",
      output: "dist",
    },
    templateFormats: ["njk", "html"],
    htmlTemplateEngine: "njk",
    markdownTemplateEngine: false,
  };
}
