"""Convert a selection on an upright archived page into its original RGB pixels."""

from io import BytesIO
from PIL import Image

SCALE = 10000


def valid_region(box):
    return (isinstance(box,list) and len(box)==4 and all(type(x) is int for x in box)
            and 0<=box[0]<box[2]<=SCALE and 0<=box[1]<box[3]<=SCALE)


def crop(data, region):
    with Image.open(BytesIO(data)) as page:
        w,h=page.size
        left,top,right,bottom=region
        box=(left*w//SCALE,top*h//SCALE,(right*w+SCALE-1)//SCALE,(bottom*h+SCALE-1)//SCALE)
        return box,page.crop(box).convert('RGB')
