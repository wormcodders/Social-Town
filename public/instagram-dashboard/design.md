# Instagram-Style Dashboard Design Document

## Design System Overview

### Color Palette (Instagram 2024)
- **Primary Background**: `#000000` (Pure Black - Dark Mode)
- **Secondary Background**: `#121212` (Card Background)
- **Tertiary Background**: `#1C1C1C` (Elevated Cards)
- **Border Color**: `#262626` (Subtle borders)
- **Text Primary**: `#FFFFFF` (White)
- **Text Secondary**: `#A8A8A8` (Gray)
- **Text Tertiary**: `#737373` (Muted)
- **Accent Blue**: `#0095F6` (Links, Buttons)
- **Accent Purple**: `#833AB4` (Gradient start)
- **Accent Pink**: `#E1306C` (Gradient middle)
- **Accent Orange**: `#F77737` (Gradient end)
- **Success Green**: `#00D26A`
- **Error Red**: `#ED4956`

### Typography
- **Font Family**: `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`
- **Profile Name**: 20px, font-weight: 600
- **Bio Text**: 14px, line-height: 1.5
- **Stats Numbers**: 16px, font-weight: 600
- **Stats Labels**: 12px, font-weight: 400
- **Button Text**: 14px, font-weight: 600

### Layout Grid
- **Container Max Width**: 935px (Desktop)
- **Profile Header Padding**: 30px
- **Grid Gap**: 4px (tight Instagram grid)
- **Card Border Radius**: 8px
- **Avatar Size (Large)**: 150px
- **Avatar Size (Small)**: 32px
- **Story Ring Size**: 168px (8px border)

### Key Components

#### 1. Profile Header Section
- Circular avatar with gradient story ring (if has stories)
- Username with verified badge
- Action buttons (Follow, Message, More)
- Stats row: Posts | Followers | Following
- Bio section with links and mentions

#### 2. Story Highlights
- Horizontal scroll container
- Circular highlight covers (87px)
- Highlight name below each
- Add new highlight button

#### 3. Content Tabs
- Tab bar with icons: Grid (Posts), Reels, Tagged
- Active state: White icon/text
- Inactive state: Gray icon/text

#### 4. Post Grid
- 3-column masonry-style grid
- Square aspect ratio (1:1)
- Hover overlay with likes/comments count
- Load more on scroll

#### 5. Subject Dashboard Cards
Each subject gets their own dashboard card featuring:
- Profile header with DP and bio
- Quick stats overview
- Recent posts preview
- Activity indicators

## Responsive Breakpoints
- **Desktop**: > 935px (full layout)
- **Tablet**: 736px - 935px (adjusted padding)
- **Mobile**: < 736px (stacked layout, smaller avatars)

## Interactions & Animations
- Avatar hover: scale(1.05) with smooth transition
- Button hover: opacity change
- Post hover: overlay fade-in with stats
- Tab switch: instant color change
- Story ring: rotating gradient animation
- Like heart: scale pop animation
