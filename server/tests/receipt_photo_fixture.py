"""Two imaginary receipts sharing one photographed page of a two-page expense scan."""

import base64
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


def receipt_scan():
    path=next((p for p in (Path("/System/Library/Fonts/Supplemental/Songti.ttc"),
                           Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")) if p.is_file()),None)
    def font(n):
        return ImageFont.truetype(str(path),n) if path else ImageFont.load_default(size=n)

    cover=Image.new("RGB",(1000,600),"#eceae4")
    ImageDraw.Draw(cover).text((80,220),"现场费用随附凭证 · 2 页",font=font(48),fill="#293646")
    photo=Image.new("RGB",cover.size,"#ccc8be")
    draw=ImageDraw.Draw(photo)
    for i,(title,item,total,code) in enumerate((("城际车票","项目现场去程","52.50","CL-001"),
                                               ("办公耗材收据","接线端子一包","18.02","HC-002"))):
        x=34+i*488
        draw.rectangle((x+4,45,x+447,553),fill="#afa99a")
        draw.rectangle((x,41,x+443,548),fill=("#f0ece3","#fffaf0")[i])
        draw.text((x+29,74),"合成演练   /   无交易效力",font=font(21),fill="#695f53")
        draw.text((x+27,140),title,font=font(48),fill="#342d2c")
        draw.line((x+28,218,x+415,218),fill="#7c7163",width=2)
        for y,s in ((247,item),(295,"2026 年 12 月 2 日"),(342,"凭据编号  "+code)):
            draw.text((x+28,y),s,font=font(25),fill="#3b3835")
        draw.line((x+28,409,x+415,409),fill="#aea598",width=2)
        draw.text((x+28,443),"人民币  ¥ "+total,font=font(34),fill="#342d2c")
    output=BytesIO()
    cover.save(output,format="TIFF",save_all=True,append_images=[photo],compression="tiff_lzw")
    return output.getvalue()


if __name__=="__main__":
    print(base64.b64encode(receipt_scan()).decode("ascii"))
