import React, { memo, useCallback, useState } from 'react';
import { Image, ImageLoadEventData, ImageProps } from 'expo-image';

import { ComicStory } from '@inkverse/shared-client/graphql/operations';
import { getStoryImageUrl } from '@inkverse/public/comicstory';
import { useIsReaderScaled } from '@/app/components/ui';

interface StoryImageProps {
  story: ComicStory | null | undefined;
  screenDetails: { width: number, height: number };
  contentToken?: string | null;
  // Fired once the image is actually on screen (used to drop the peek sheet covering the first page)
  onDisplay?: () => void;
  // Defaults to 'memory-disk', so a page scrolled back to doesn't have to be decoded again
  cachePolicy?: ImageProps['cachePolicy'];
}

// On screens wider than this (tablets, phones in landscape) the issue reader rests zoomed out, so the
// comic is a centred column of this width instead of filling the screen
export const READER_COLUMN_WIDTH = 600;

// While the reader is scaled, page edges fall between pixels and the background shows through as a
// hairline between two pages. Each page then overlaps the one below by this much to cover it.
const PAGE_BLEED = 1;

export const StoryImage = ({ story, screenDetails, contentToken, onDisplay, cachePolicy = 'memory-disk' }: StoryImageProps) => {
  const storyImageUrl = getStoryImageUrl({ storyImageAsString: story?.storyImageAsString, token: contentToken || undefined });
  const [aspectRatio, setAspectRatio] = useState(getInitialAspectRatio(story?.width, story?.height, screenDetails));
  const bleed = useIsReaderScaled() ? PAGE_BLEED : 0;

  const handleImageLoad = useCallback((event: ImageLoadEventData) => {
    const { width, height } = event.source;
    setAspectRatio(width / height);
  }, [story?.uuid]);

  if (!storyImageUrl) return null;

  return (
    <Image
      // The negative margin keeps the row's height the same with or without the bleed
      style={{ width: screenDetails.width, height: Math.floor(screenDetails.width / aspectRatio) + bleed, marginBottom: -bleed }}
      source={{ uri: storyImageUrl }}
      onLoad={handleImageLoad}
      onDisplay={onDisplay}
      cachePolicy={cachePolicy}
      recyclingKey={story?.uuid}
      contentFit="cover"
    />
  );
};

function getInitialAspectRatio(width: number | null | undefined, height: number | null | undefined, screenDetails: { width: number, height: number }) {
  if (width && height) {
    return width / height;
  }

  return screenDetails.width / screenDetails.height;
}

function arePropsEqual(prevProps: StoryImageProps, nextProps: StoryImageProps) {
  return prevProps.story?.uuid === nextProps.story?.uuid;
}

export default memo(StoryImage, arePropsEqual);